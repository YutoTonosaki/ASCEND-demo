const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');
const config = getDefaultConfig(__dirname);
// Only pure domain modules are imported from the production source tree.
config.watchFolders = [path.resolve(__dirname,'../../my-app/src')];
config.resolver.nodeModulesPaths = [path.join(__dirname,'node_modules')];
config.resolver.disableHierarchicalLookup = true;
config.resolver.assetExts = [...new Set([...config.resolver.assetExts,'wasm'])];
config.server.enhanceMiddleware = middleware => (req,res,next) => {
  res.setHeader('Cross-Origin-Embedder-Policy','credentialless');
  res.setHeader('Cross-Origin-Opener-Policy','same-origin');
  return middleware(req,res,next);
};
module.exports=config;
