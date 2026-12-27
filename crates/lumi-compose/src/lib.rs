#![doc = include_str!("../README.md")]
#![cfg(windows)]
mod canvas;
mod desktop;
mod render;
pub use canvas::{rgba, Align, Canvas};
pub use render::Renderer;
