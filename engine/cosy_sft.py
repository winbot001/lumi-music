# SPDX-License-Identifier: MIT
"""CPU-only inference for the two Mandarin presets of CosyVoice-300M-SFT.

The graph is specialized for an unpadded, single utterance. No dynamic YAML,
remote code, prompts, speaker extraction, training or arbitrary model identifiers.
Checkpoint names and architecture follow FunAudioLLM/CosyVoice's SFT recipe.
See docs/cosyvoice.md for provenance, architecture references and licenses.
"""
from __future__ import annotations

import base64
import hashlib
import math
from pathlib import Path
from typing import Callable

import tiktoken
import torch
import torch.nn.functional as F


RATE = 22050
VOICES = ("中文女", "中文男")
FILES = {
    'llm.pt': 'd198ce56636e1eb1c9d0cb0d6e3529de8fdfd3fd45075c346296b0d6dcfc54ea',
    'flow.pt': '21eae78c105b5e1c6c337b04f667843377651b4bcfb2d43247ed3ad7fd0a3470',
    'hift.pt': '91e679b6ca1eff71187ffb4f3ab0444935594cdcc20a9bd12afad111ef8d6012',
    'spk2info.pt': 'e3b1d62ca87cdcb25a9003fa0c8f2cba5c94f55b0d5f80f0b63ef8c22d919cfc',
    'multilingual.tiktoken': 'b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126',
}
DEFAULT_DIR = Path(__file__).resolve().parents[1] / 'models' / 'cosyvoice'


def _files(directory):
    for name, digest in FILES.items():
        file = directory / name
        if file.is_symlink() or not file.is_file():
            raise FileNotFoundError(name)
        with file.open("rb") as handle:
            if hashlib.file_digest(handle, 'sha256').hexdigest() != digest:
                raise ValueError('damaged-model')


def _tokens(directory):
    # Whisper multilingual byte pair ranks, MIT. Never request a hub cache.
    pairs = (directory / 'multilingual.tiktoken').read_bytes().splitlines()
    ranks = {base64.b64decode(key): int(n) for key, n in map(bytes.split, pairs)}
    return tiktoken.Encoding(
        name="cosyvoice-multilingual", mergeable_ranks=ranks, special_tokens={},
        pat_str=r"'s|'t|'re|'ve|'m|'ll|'d| ?\p{L}+| ?\p{N}+| ?[^\s\p{L}\p{N}]+|\s+(?!\S)|\s+"
    )


def _weights(directory, name):
    return torch.load(directory / name, weights_only=True, map_location='cpu', mmap=True)


def _dense(weights, key, x):
    return F.linear(x, weights[key + '.weight'], weights.get(key + '.bias'))


def _norm(weights, key, x, eps=1e-5):
    return F.layer_norm(x, (x.shape[-1],), weights[key + '.weight'], weights[key + '.bias'], eps)


def _conv(weights, key, x, dil=1, stride=1, padding=None, transpose=False):
    w = weights[key + '.weight']
    op = F.conv_transpose1d if transpose else F.conv1d
    if padding is None:
        padding = dil * (w.shape[-1] // 2)
    return op(x, w, weights[key + '.bias'], stride=stride, padding=padding, dilation=dil)


def _positions(size, width):
    # Positive relative distances come first. A one-token decoding step
    # needs only the nonnegative half of this table.
    freq = torch.exp(torch.arange(0, width, 2) * (-math.log(10000) / width))
    angles = torch.arange(size - 1, -size, -1)[:, None] * freq
    return torch.stack((angles.sin(), angles.cos()), dim=-1).flatten(1)


class Encoder:
    """Relative-attention encoders with incremental K/V history for speech tokens."""
    def __init__(self, weights, name, quantize=False):
        self.p = {k[len(name)+1:]: v for k, v in weights.items() if k.startswith(name + '.')}
        self.lm = name == 'llm'
        self.masked = name != 'encoder'
        self.width = self.p['after_norm.weight'].numel()
        self.layers = [f'encoders.{i}.' for i in range(14 if self.lm else 6)]
        self.projections = {}
        self.capacity = 0
        self.packed = {}
        if quantize:
            # Per-channel, runtime packing. Checkpoints on disk stay untouched.
            for key, w in self.p.items():
                if not key.endswith('.weight') or w.ndim != 2 or key.endswith('linear_pos.weight'):
                    continue
                scales = w.abs().amax(dim=1).clamp_min(1e-6) / 127
                qw = torch.quantize_per_channel(w, scales, torch.zeros_like(scales, dtype=torch.int64), 0, torch.qint8)
                self.packed[key[:-7]] = torch.ops.quantized.linear_prepack(qw, self.p.get(key[:-7] + '.bias'))

    def _project(self, k, x):
        if k in self.packed:
            return torch.ops.quantized.linear_dynamic(x, self.packed[k], True)
        return _dense(self.p, k, x)

    def __call__(self, x, cache=None):
        p, project = self.p, self._project
        x = _norm(p, 'embed.out.1', project('embed.out.0', x))
        x = (x.relu() if self.lm else x) * math.sqrt(self.width)
        qlen = len(x)
        keys = qlen + (len(cache[0][0]) if cache else 0)
        if self.lm and keys > self.capacity:
            self.capacity = max(keys, self.capacity + 96)
            pos = _positions(self.capacity, self.width)
            self.projections = {l: _dense(p, l+'self_attn.linear_pos', pos).view(len(pos), -1, 64)
                                for l in self.layers}
        elif not self.lm:
            pos = _positions(keys, self.width)
        mask = torch.ones(qlen, keys, dtype=torch.bool).triu(1) if self.masked and qlen > 1 else None
        for i, layer in enumerate(self.layers):
            attn = layer + 'self_attn.'
            z = _norm(p, layer + ('norm1' if self.lm else 'norm_mha'), x, 1e-12)
            q, k, v = (project(attn+'linear_'+s, z).view(qlen, -1, 64) for s in 'qkv')
            if cache is not None:
                if i < len(cache):
                    k, v = torch.cat((cache[i][0], k)), torch.cat((cache[i][1], v))
                    cache[i] = (k, v)
                else:
                    cache.append((k, v))
            if self.lm:
                positions = self.projections[layer][self.capacity-keys:self.capacity+qlen-1]
            else:
                positions = _dense(p, attn+'linear_pos', pos).view(-1, self.width // 64, 64)
            content = (q + p[attn+'pos_bias_u']).transpose(0, 1) @ k.permute(1, 2, 0)
            relative = (q + p[attn+'pos_bias_v']).transpose(0, 1) @ positions.permute(1, 2, 0)
            if qlen > 1:
                # Row r starts at relative distance r; rows run from left to right.
                relative = relative.as_strided((relative.size(0), qlen, keys),
                    (relative.stride(0), relative.stride(1)-1, 1), qlen-1)
            scores = (content + relative) / 8
            if mask is not None:
                scores.masked_fill_(mask, -torch.inf)
            out = (scores.softmax(-1) @ v.transpose(0, 1)).transpose(0, 1).reshape(qlen, -1)
            x = x + project(attn + 'linear_out', out)
            z = _norm(p, layer + ('norm2' if self.lm else 'norm_ff'), x, 1e-12)
            ff = layer + 'feed_forward.'
            z = project(ff+'w_1', z)
            x = x + project(ff+'w_2', F.relu(z) if self.lm else F.silu(z))
        return _norm(p, 'after_norm', x)


def _sample(logits, history, min_count):
    if len(history) < min_count:
        logits[-1] = -torch.inf
    prob = logits.softmax(0)
    values, ids = prob.topk(25)
    values.masked_fill_((values.cumsum(0)-values) >= 0.8, 0.)
    token = ids[values.multinomial(1)].item()
    if token in history[-10:]:
        prob[token] = 0.
        if prob.sum() > 0:
            token = prob.multinomial(1).item()
    return token


class AcousticTokens:
    def __init__(self, directory, quantize=True):
        self.encode = _tokens(directory)
        self.p = p = _weights(directory, 'llm.pt')
        self.words = Encoder(p, 'text_encoder')
        self.decoder = Encoder(p, 'llm', quantize and 'x86' in torch.backends.quantized.supported_engines)

    def __call__(self, text, speaker, tick):
        p = self.p
        ids = self.encode.encode_ordinary(text)
        if not 1 <= len(ids) <= 160:
            raise ValueError('invalid-tokens')
        words = _dense(p, 'text_encoder_affine_layer', self.words(p['text_embedding.weight'][ids]))
        identity = _dense(p, 'spk_embed_affine_layer', speaker)
        start, task = p['llm_embedding.weight'].split(1)
        step = torch.cat((start, identity, words, task))
        history, cache = [], []
        for _ in range(min(720, 20*len(ids))):
            tick()
            frame = self.decoder(step, cache)[-1]
            token = _sample(_dense(p, 'llm_decoder', frame), history, len(ids)*2)
            if token == 4096:
                break
            history.append(token)
            step = p['speech_embedding.weight'][token:token+1]
        if len(history) < 3:
            raise ValueError('too-short')
        return history

def _block(p, name, x):
    base = name + '.block.'
    return F.mish(F.group_norm(_conv(p, base+'0', x), 8, p[base+'1.weight'], p[base+'1.bias']))


def _transform(p, name, x, clock):
    # Residual path with time embedding, followed by four full-context
    # transformer blocks for acoustic features. All frames in each batch are valid.
    time_bias = _dense(p, name+'.0.mlp.1', F.mish(clock)).unsqueeze(-1)
    act = _block(p, name+'.0.block1', x) + time_bias
    act = _block(p, name+'.0.block2', act) + _conv(p, name+'.0.res_conv', x)
    x = act.transpose(1, 2).contiguous()
    for j in range(4):
        base = f"{name}.1.{j}."
        hidden = _norm(p, base+'norm1', x)
        q, k, v = (_dense(p, base+'attn1.to_'+s, hidden).reshape(2, x.size(1), 8, 64).transpose(1, 2)
                   for s in 'qkv')
        att = F.scaled_dot_product_attention(q, k, v).transpose(1, 2).reshape(2, x.size(1), 512)
        x += _dense(p, base+'attn1.to_out.0', att)
        hidden = F.gelu(_dense(p, base+'ff.net.0.proj', _norm(p, base+'norm3', x)))
        x += _dense(p, base+'ff.net.2', hidden)
    return x.transpose(1, 2).contiguous()


class AcousticFlow:
    """Cosine-scheduled conditional flow matching with classifier-free guidance."""
    def __init__(self, directory):
        self.p = _weights(directory, 'flow.pt')
        self.encoder = Encoder(self.p, 'encoder')
        self.est = {k.removeprefix('decoder.estimator.'): v for k,v in self.p.items()
                    if k.startswith('decoder.estimator.')}
        self.freq = torch.exp(torch.arange(160) * (-math.log(10000.) / 159.))

    def _regulate(self, h, frames):
        p = self.p
        x = h.T.unsqueeze(0)
        def stretch(seg, size):
            return F.interpolate(seg.contiguous(), size=size, mode='linear', align_corners=False)
        if len(h) <= 40:
            x = stretch(x, frames)
        else:
            # Keep 20-code edge regions aligned with training windows.
            x = torch.cat([stretch(x[:, :, :20], 34), stretch(x[:, :, 20:-20], frames-68),
                           stretch(x[:, :, -20:], 34)], dim=2)
        for layer in range(0, 12, 3):
            x = _conv(p, f'length_regulator.model.{layer}', x)
            key = f'length_regulator.model.{layer+1}'
            x = F.mish(F.group_norm(x, 1, p[key+'.weight'], p[key+'.bias']))
        return _conv(p, 'length_regulator.model.12', x)

    def estimate(self, state, t, conditions, tick):
        p = self.est
        angle = t*1000*self.freq
        clock = _dense(p, 'time_mlp.linear_1', torch.cat([angle.sin(), angle.cos()]).view(1, -1))
        clock = _dense(p, 'time_mlp.linear_2', F.silu(clock))
        x = torch.cat((state.expand(2, -1, -1), conditions), dim=1)
        fine = _transform(p, 'down_blocks.0', x, clock)
        half = _conv(p, 'down_blocks.0.2.conv', fine, stride=2)
        coarse = _transform(p, 'down_blocks.1', half, clock)
        x = _conv(p, 'down_blocks.1.2', coarse)
        for layer in range(12):
            tick()
            x = _transform(p, f'mid_blocks.{layer}', x, clock)
        for i, skip in enumerate((coarse, fine)):
            x = torch.cat([x[:, :, :skip.shape[-1]], skip], dim=1)
            x = _transform(p, f'up_blocks.{i}', x, clock)
            x = (_conv(p, 'up_blocks.0.2.conv', x, stride=2, padding=1, transpose=True)
                 if i == 0 else _conv(p, 'up_blocks.1.2', x))
        return _conv(p, 'final_proj', _block(p, 'final_block', x))

    def __call__(self, tokens, speaker, tick):
        p = self.p
        speaker = _dense(p, 'spk_embed_affine_layer', speaker)
        encoded = self.encoder(p['input_embedding.weight'][tokens])
        frames = int(len(tokens) * RATE / (50*256))
        latent = self._regulate(_dense(p, 'encoder_proj', encoded), frames)
        features = torch.cat([latent, speaker.unsqueeze(-1).expand(1, 80, frames), torch.zeros_like(latent)], dim=1)
        conditions = torch.cat([features, torch.zeros_like(features)])
        state = torch.randn_like(latent)
        times = 1.-torch.linspace(0., math.pi/2., 11).cos()
        for t, dt in zip(times, times.diff()):
            prediction, base = self.estimate(state, t, conditions, tick).chunk(2)
            state.add_((1.7 * prediction - 0.7 * base) * dt)
        return state


def _residual(p, name, x):
    for i, stride in enumerate((1, 3, 5)):
        y = x
        for layer, dilation in ((1, stride), (2, 1)):
            alpha = p[f'{name}.activations{layer}.{i}.alpha'].view(1, -1, 1)
            z = y + (y * alpha).sin().square() / (alpha + 1.e-9)
            y = _conv(p, f'{name}.convs{layer}.{i}', z, dil=dilation)
        x = x + y
    return x


class Vocoder:
    """HiFT neural source/filter vocoder, 22.05 kHz."""
    def __init__(self, directory):
        self.p = p = _weights(directory, 'hift.pt')
        for name in list(p):
            if name.endswith('.weight_v'):
                k = name[:-2]
                w = p.pop(name)
                scale = p.pop(k+'_g') / torch.linalg.vector_norm(w, dim=(1,2), keepdim=True)
                p[k] = w * scale
        self.window = torch.hann_window(16)

    def _source(self, mel):
        p = self.p
        x = mel
        for i in range(0, 10, 2):
            x = F.elu(_conv(p, f'f0_predictor.condnet.{i}', x))
        f0 = _dense(p, 'f0_predictor.classifier', x.transpose(1, 2)).abs()
        pitch = f0.repeat_interleave(256, dim=1)
        phase = (pitch * torch.arange(1, 10) / RATE).cumsum(1).remainder_(1.).mul_(2*math.pi)
        phase[:, :, 1:] += (torch.rand(1, 1, 8) * 2 - 1) * math.pi
        voiced = pitch > 10
        noise = torch.where(voiced, 0.003, 0.1 / 3.) * torch.randn_like(phase)
        excitation = phase.sin_() * voiced * .1 + noise
        source = _dense(p, 'm_source.l_linear', excitation).tanh().squeeze(-1)
        spec = torch.stft(source, 16, 4, window=self.window, return_complex=True)
        return torch.cat([spec.real, spec.imag], dim=1)

    def __call__(self, mel, tick):
        p = self.p
        harmonics = self._source(mel)
        x = _conv(p, 'conv_pre', mel)
        for level in range(2):
            x = _conv(p, f'ups.{level}', F.leaky_relu(x, .1), stride=8, padding=4, transpose=True)
            if level == 1:
                x = F.pad(x, (1, 0), mode='reflect')
            source = _conv(p, f'source_downs.{level}', harmonics, stride=(8,1)[level], padding=(4,0)[level])
            x = x + _residual(p, f'source_resblocks.{level}', source)
            combined = torch.zeros_like(x)
            for kernel in range(3):
                tick()
                combined.add_(_residual(p, f'resblocks.{level*3+kernel}', x))
            x = combined / 3
        log_mag, phase = _conv(p, 'conv_post', F.leaky_relu(x)).chunk(2, dim=1)
        spec = torch.polar(log_mag.exp().clamp(max=100), phase.sin())
        result = torch.istft(spec, 16, 4, window=self.window).flatten().clamp(-.99, .99)
        if not result.isfinite().all() or result.abs().max() < .0001:
            raise ValueError('bad-wave')
        return (result * 32767).round_().to(torch.int16).numpy().tobytes()


class CosySFT:
    """A preset-only model. No inference input may contain a file path or audio."""
    def __init__(self, directory=DEFAULT_DIR):
        _files(directory)
        speakers = _weights(directory, 'spk2info.pt')
        self.speakers = {k: F.normalize(speakers[k]['embedding']) for k in VOICES}
        self.semantic = AcousticTokens(directory)
        self.flow = AcousticFlow(directory)
        self.hift = Vocoder(directory)

    @torch.inference_mode()
    def speak(self, text: str, voice: str, tick: Callable[[], None] = lambda: None):
        if voice not in VOICES:
            raise ValueError('invalid-voice')
        tick()
        speaker = self.speakers[voice]
        tokens = self.semantic(text, speaker, tick)
        tick()
        mel = self.flow(tokens, speaker, tick)
        tick()
        return self.hift(mel, tick)
