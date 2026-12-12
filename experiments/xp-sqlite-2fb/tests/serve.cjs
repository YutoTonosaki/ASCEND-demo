const http=require('node:http');const fs=require('node:fs');const path=require('node:path');
const root=path.resolve(process.argv[2]||'dist');const port=Number(process.argv[3]||8155);
http.createServer((req,res)=>{
 res.setHeader('Cross-Origin-Embedder-Policy','credentialless');res.setHeader('Cross-Origin-Opener-Policy','same-origin');res.setHeader('Cache-Control','no-store');
 let file;try{file=path.resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname));}catch{res.writeHead(400);res.end();return;}
 if(file!==root&&!file.startsWith(root+path.sep)){res.writeHead(403);res.end();return;}
 if(fs.existsSync(file)&&fs.statSync(file).isDirectory())file=path.join(file,'index.html');
 if(!fs.existsSync(file)){res.writeHead(404);res.end('Not found');return;}
 res.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.wasm':'application/wasm','.json':'application/json'})[path.extname(file)]||'application/octet-stream');
 fs.createReadStream(file).pipe(res);
}).listen(port,'127.0.0.1',()=>console.log(`SQLite Lab http://127.0.0.1:${port}`));
