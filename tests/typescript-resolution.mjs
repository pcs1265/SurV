const sourceRoot = new URL('../src/', import.meta.url).href;

export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND' || !specifier.startsWith('.')
      || !context.parentURL?.startsWith(sourceRoot)
      || /\.[^/]+$/.test(specifier)) throw error;
    const url = new URL(specifier + '.ts', context.parentURL).href;
    if (!url.startsWith(sourceRoot)) throw error;
    return nextResolve(url, context);
  }
}
