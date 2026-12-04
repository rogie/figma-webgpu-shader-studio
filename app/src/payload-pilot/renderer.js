import { mountEmbedPreview } from '../embedPage.js';

window.mountShaderStudioPayloadPreview = function (canvas, data, onError) {
  const { row, dependencies, assetUrls } = data;
  return mountEmbedPreview({ id: row.id, kind: 'composition' }, canvas, onError, {
    getShader: async () => row,
    getShadersByIds: async (ids) => ids.flatMap((id) => dependencies[id] ? [dependencies[id]] : []),
    getAssetUrls: async (paths) => Object.fromEntries(paths.map((path) => [path, assetUrls[path]])),
  });
};
