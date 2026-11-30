// Node-only stand-in for Cloudflare's built-in "cloudflare:email" module (used by tests/local preview).
export async function resolve(specifier, context, next) {
  if (specifier === "cloudflare:email")
    return {
      shortCircuit: true,
      url: "data:text/javascript,export class EmailMessage{constructor(from,to,raw){this.from=from;this.to=to;this.raw=raw}}",
    };
  return next(specifier, context);
}
