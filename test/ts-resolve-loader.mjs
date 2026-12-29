// Test loader: the worker sources use bundler-style extensionless
// relative imports ('./client'), which Node ESM can't resolve natively.
// This resolve hook retries with a '.ts' suffix. Type stripping is
// built into modern Node — no transpile step needed.
export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('.') && !/\.[a-z0-9]+$/i.test(specifier)) {
    try {
      return await nextResolve(`${specifier}.ts`, context)
    } catch { /* fall through to original error */ }
  }
  return nextResolve(specifier, context)
}
