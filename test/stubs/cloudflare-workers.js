// Stand-in for the "cloudflare:workers" module when running tests in Node.
export class DurableObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }
}
