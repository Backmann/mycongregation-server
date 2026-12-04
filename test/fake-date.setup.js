// Test-only: every test believes it is FAKE_NOW (ISO); time moves on from there.
const target = Date.parse(process.env.FAKE_NOW || '');
if (!Number.isNaN(target)) {
  const R = Date;
  const off = target - R.now();
  class D extends R {
    constructor(...a) {
      if (a.length === 0) super(R.now() + off);
      else super(...a);
    }
    static now() {
      return R.now() + off;
    }
  }
  global.Date = D;
}
