'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parsePlayerQuery, sanitizeQueryData, formatPlayerQuery } = require('../lib/agent-player-query');
test('精准播放问题只读解析，不误把命令当查询', () => {
  const cases = [['下一首是什么歌？','next'], ['接下来放什么','next'], ['队列有几首','queue-count'], ['现在音量多少','volume'], ['当前播放模式是什么','mode'], ['播放进度','progress'], ['现在放什么歌','current']];
  for (const [input, expected] of cases) assert.equal(parsePlayerQuery(input), expected, input);
  for (const input of ['下一首','声音大一点','下一首然后暂停','告诉我天气','调大音量']) assert.equal(parsePlayerQuery(input), null, input);
});
test('查询结果只保留当前所需的安全字段，不含路径、URL、密钥', () => {
  const raw = { hasTrack:true, title:'A', artist:'B', playing:true, path:'private', stream:'url', secret:'token' };
  const data = sanitizeQueryData('current', raw);
  assert.deepEqual(data, {hasTrack:true,title:'A',artist:'B',playing:true});
  assert.match(formatPlayerQuery('current', data), /正在播放《A》 · B/);
  assert.equal(sanitizeQueryData('queue-count',{count:-1}),null);
  assert.equal(sanitizeQueryData('volume',{volume:'0.5'}),null);
});
test('不预测随机播放，无数据不误报，音量与进度基于真实数值', () => {
  assert.match(formatPlayerQuery('next', sanitizeQueryData('next',{kind:'shuffle'})), /尚未确定/);
  assert.match(formatPlayerQuery('next', sanitizeQueryData('next',{kind:'end'})), /停止/);
  assert.match(formatPlayerQuery('volume',sanitizeQueryData('volume',{volume:0.65,muted:false})), /65%/);
  assert.match(formatPlayerQuery('progress',sanitizeQueryData('progress',{hasTrack:true,position:62,duration:180})), /1 分 02 秒/);
  assert.match(formatPlayerQuery('queue-count',null), /没有收到/);
});
