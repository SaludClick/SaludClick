const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const path=require('node:path');
for (const production of [false, true]) test(`backend starts HTTP and sockets with isolated dependencies (production=${production})`,()=>{
    const source=`
      require('./tests/support/isolate-database.cjs');
      let reads=0;
      const pool={query:async sql=>{if(!/^SELECT (?:1|NOW\(\))/.test(sql))throw new Error('Unexpected database access');reads++;return {rows:[{ok:1,fecha:new Date()}]};},end:async()=>{}};
      require.cache[require.resolve('./src/config/database')].exports=pool;
      require.cache[require.resolve('./src/config/prisma')].exports={$connect:async()=>{},$disconnect:async()=>{}};
      process.env.PORT='0';
      process.env.NODE_ENV=${JSON.stringify(production ? 'production' : 'test')};
      if (${production}) {
          Object.assign(process.env, {
              RENDER:'true', JWT_SECRET:'x'.repeat(48), CORS_ORIGINS:'https://saludclick.example',
              FRONTEND_URL:'https://saludclick.example', DATABASE_URL:'postgresql://test:test@database.example/salud',
              REDIS_URL:'redis://internal', GOOGLE_CLIENT_ID:'test.apps.googleusercontent.com',
              RECAPTCHA_SECRET_KEY:'x'.repeat(24), RECAPTCHA_ALLOWED_HOSTNAMES:'saludclick.example',
              PRIVATE_STORAGE_URL:'https://testproject.supabase.co', PRIVATE_STORAGE_BUCKET:'saludclick-privado',
              PRIVATE_STORAGE_KEY:'sb_secret_'+'x'.repeat(24), PRIVATE_SCAN_URL:'https://scanner.example/scan',
              PRIVATE_SCAN_TOKEN:'a'.repeat(64), RESEND_API_KEY:'re_test', RESEND_FROM:'test@example.com'
          });
          const fetchLocal=fetch;
          globalThis.fetch=(url,options)=>url==='https://testproject.supabase.co/storage/v1/bucket/saludclick-privado'
            ? Promise.resolve(Response.json({public:false})) : fetchLocal(url,options);
      }
      const {httpServer,io}=require('./server');
      httpServer.once('listening',async()=>{
        try{
          const health=await fetch('http://127.0.0.1:'+httpServer.address().port+'/healthz');
          if(health.status!==200||reads!==1)throw new Error('Liveness must not query PostgreSQL');
          const response=await fetch('http://127.0.0.1:'+httpServer.address().port+'/api/health');
          const data=await response.json();
          if(response.status!==200||!data.ok||!io._nsps.has('/administrativo')||!io._nsps.has('/'))throw new Error('Bootstrap contract failed');
          console.log('STARTUP_VERIFIED '+JSON.stringify({http:response.status,channels:2,reads}));
        }catch{process.exitCode=1;}
        finally{io.close();}
      });
    `;
    const result=spawnSync(process.execPath,['--max-old-space-size=224','-e',source],{cwd:path.resolve(__dirname,'..'),encoding:'utf8',timeout:15000});
    assert.equal(result.status,0,'The isolated backend must start and stop without altering existing servers.');
    assert.match(result.stdout,/STARTUP_VERIFIED /);
});
