import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const moduleCache = new Map();

/**
 * Shared, in-memory cached JSX loader for Node/JSDOM unit & integration tests.
 * Eliminates per-file esbuild.build() boilerplate and temp-dir churn by
 * importing compiled ESM directly via data URLs with externalized packages.
 */
export async function loadJsxModule({ contents, fromUrl, resolveDir, plugins = [] }) {
  const dir = resolveDir || fileURLToPath(new URL('.', fromUrl));
  const cacheable = plugins.length === 0;
  const cacheKey = cacheable
    ? createHash('sha256').update(dir).update('\0').update(contents).digest('hex')
    : null;

  if (cacheable && moduleCache.has(cacheKey)) {
    return moduleCache.get(cacheKey);
  }

  const localRequire = fromUrl ? createRequire(fromUrl) : require;
  const compiled = await build({
    stdin: { contents, loader: 'jsx', resolveDir: dir },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    jsx: 'automatic',
    loader: { '.css': 'empty' },
    plugins: [
      ...plugins,
      {
        name: 'workbench-installed-packages',
        setup(builder) {
          builder.onResolve({ filter: /^[^./]/ }, ({ path: specifier }) => ({
            path: pathToFileURL(localRequire.resolve(specifier)).href,
            external: true,
          }));
        },
      },
    ],
  });

  const code = compiled.outputFiles[0].text;
  const mod = await import(`data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`);
  if (cacheable) moduleCache.set(cacheKey, mod);
  return mod;
}
