//! Scalar critically damped spring. Exact time step preserves velocity on retarget.
#[derive(Default, Clone, Copy, Debug)]
pub struct Spring {
    x: f32,
    v: f32,
    target: f32,
}
impl Spring {
    pub fn value(self) -> f32 {
        self.x
    }
    pub fn active(self) -> bool {
        self.x != self.target || self.v != 0.
    }
    pub fn aim(&mut self, target: f32, animation: bool) {
        self.target = target;
        if !animation {
            self.rest()
        }
    }
    fn rest(&mut self) {
        self.x = self.target;
        self.v = 0.
    }
    pub fn step(&mut self, dt: f32) {
        if !self.active() {
            return;
        }
        if dt > 0.5 {
            self.rest();
            return;
        }
        let omega = 25.;
        let d = self.x - self.target;
        let a = self.v + omega * d;
        let decay = (-omega * dt).exp();
        self.x = self.target + (d + a * dt) * decay;
        self.v = (self.v - omega * a * dt) * decay;
        if (self.x - self.target).abs() < 0.0008 && self.v.abs() < 0.025 {
            self.rest()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reduced_motion() {
        let mut x = Spring::default();
        x.aim(1., false);
        assert_eq!(x.value(), 1.);
        assert!(!x.active());
    }
    #[test]
    fn retarget() {
        let mut x = Spring::default();
        x.aim(1., true);
        x.step(0.06);
        let before = x.value();
        x.aim(0., true);
        assert_eq!(x.value(), before);
        x.step(0.001);
        assert!(x.value() > before);
        x.step(1.);
        assert!(!x.active());
    }
    #[test]
    fn frame_independent() {
        let mut x = Spring::default();
        x.aim(1., true);
        let mut y = x;
        x.step(0.1);
        for _ in 0..10 {
            y.step(0.01)
        }
        assert!((x.value() - y.value()).abs() < 0.00001);
    }
}
