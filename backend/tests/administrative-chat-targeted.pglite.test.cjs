const assert=require('node:assert/strict');
const express=require('express');
const {PGlite}=require('@electric-sql/pglite');
const {test}=require('node:test');
const {createRepository}=require('../src/repositories/administrative.repository');
const {createController}=require('../src/controllers/administrative.controller');
const {createRouter}=require('../src/routes/administrative.routes');
const {PDFDocument}=require('pdf-lib');

test('Vitalix acepta datos completos del formulario junto al PDF y rechaza datos incompletos',async()=>{
    const received=[];
    const controller=createController({repo:{visitorMessage:async(hash,content,key,identity)=>{
      received.push({hash,content,key,identity});
      return {caso:{id:41,cliente_id:null},mensaje:{id:71,caso_id:41,contenido:'Solicitud de activación con documento de identidad.'},solicitud_identidad:{estado:'PENDIENTE'}};
    }}});
    const pdf=await PDFDocument.create();pdf.addPage();
    const body={contenido:'Solicitud de activación',idempotency_key:'223e4567-e89b-42d3-a456-426614174000',solicitud_identidad:{
      datos:{nombre:'Ana',apellido:'Prueba',correo:'ana@example.test',tipo_alta:'FARMACIA'},
      documento:{nombre:'identidad.pdf',contenido:await pdf.saveAsBase64()}
    }};
    const call=async payload=>{
      let status=200,result;
      await controller.visitorMessage({visitorHash:'guest-test',body:payload},{
        headersSent:false,status(code){status=code;return this;},json(value){result=value;}
      });
      return {status,result};
    };
    const missing=await call({...body,solicitud_identidad:{...body.solicitud_identidad,datos:{...body.solicitud_identidad.datos,apellido:''}}});
    assert.equal(missing.status,400,'Los campos obligatorios siguen validados.');
    assert.equal(received.length,0,'No se persiste el PDF con datos incompletos.');
    const sent=await call(body);
    assert.equal(sent.status,200);
    assert.equal(received.length,1);
    assert.deepEqual(received[0].identity.datos,{nombre:'Ana',apellido:'Prueba',correo:'ana@example.test',cedula:null,tipo_documento:null,tipo_alta:'FARMACIA'});
    assert.equal(received[0].identity.nombre,'identidad.pdf');
    assert.equal(received[0].identity.pdf.subarray(0,4).toString(),'%PDF');
    assert.equal(sent.result.solicitud_identidad.estado,'PENDIENTE');
});

test('chat Vitalix: conversa agrupada por cliente, PDF visible y descarga limitada a su dueño',async t=>{
    const db=new PGlite();
    t.after(()=>db.close());
    await db.exec(`CREATE TABLE usuarios(id integer PRIMARY KEY,nombre text,apellido text,correo text,rol_id integer,estado text);
      CREATE TABLE administrative_cases(id serial PRIMARY KEY,cliente_id integer REFERENCES usuarios(id),responsable_id integer,tipo text NOT NULL,asunto text NOT NULL,categoria text NOT NULL,estado text NOT NULL DEFAULT 'ABIERTA',created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),resuelta_at timestamptz,cerrada_at timestamptz,visitante_hash text,visitante_expira_at timestamptz);
      CREATE TABLE administrative_messages(id serial PRIMARY KEY,caso_id integer NOT NULL REFERENCES administrative_cases(id),remitente_id integer REFERENCES usuarios(id),contenido text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),leido_at timestamptz);
      CREATE TABLE administrative_audit(id serial PRIMARY KEY,actor_id integer,accion text,entidad text,registro_id text,resultado text,campos text[],created_at timestamptz DEFAULT now());
      CREATE TABLE vitalix_solicitudes_identidad(caso_id integer PRIMARY KEY REFERENCES administrative_cases(id),datos jsonb NOT NULL,nombre_pdf text NOT NULL,pdf bytea NOT NULL,clave_envio uuid NOT NULL,huella char(64) NOT NULL,estado text NOT NULL DEFAULT 'PENDIENTE',motivo text,validado_por integer,validado_at timestamptz,created_at timestamptz NOT NULL DEFAULT now());`);
    await db.exec(`INSERT INTO usuarios(id,nombre,apellido,correo,rol_id,estado) VALUES(1,'Admin','Prueba','admin@test.local',1,'ACTIVO'),(21,'Cliente','Uno','uno@test.local',2,'ACTIVO'),(22,'Cliente','Dos','dos@test.local',2,'ACTIVO');
      INSERT INTO administrative_cases(id,cliente_id,tipo,asunto,categoria,updated_at) VALUES(10,21,'CONVERSACION','Chat','SOPORTE',now()),(11,21,'SOLICITUD','Alta de cuenta','CUENTA',now()+interval '1 second'),(12,22,'CONVERSACION','Chat','SOPORTE',now());
      INSERT INTO administrative_messages(id,caso_id,remitente_id,contenido) VALUES(1,10,21,'Mensaje antiguo del cliente uno'),(2,11,21,'Solicitud de cuenta con PDF'),(3,12,22,'Mensaje privado del cliente dos');
      INSERT INTO vitalix_solicitudes_identidad(caso_id,datos,nombre_pdf,pdf,clave_envio,huella) VALUES(11,'{}','identidad.pdf',decode('255044462d74657374','hex'),'123e4567-e89b-42d3-a456-426614174000',repeat('a',64));`);

    const prisma={$queryRawUnsafe:async(sql,...args)=>(await db.query(sql,args)).rows};
    const repo=createRepository(prisma);
    const filters={buscar:'',estado:'',tipo:'',desde:null,hasta:null,limit:20,page:1,bandeja:''};
    const inbox=await repo.cases(1,true,filters);
    assert.equal(inbox.total,2,'La bandeja debe contar dos clientes, no tres filas históricas.');
    assert.equal(inbox.casos.filter(row=>row.cliente_id===21).length,1);
    const merged=await repo.caseDetail(1,true,11);
    assert.deepEqual(merged.mensajes.map(message=>message.contenido),['Mensaje antiguo del cliente uno','Solicitud de cuenta con PDF']);
    assert.equal(merged.mensajes[1].documento_identidad,'identidad.pdf');
    assert.equal(merged.solicitud_identidad.caso_id,11);
    assert.equal((await repo.caseDetail(21,false,10)).mensajes.length,2);
    assert.equal(await repo.identityPdfClient(21,11).then(doc=>doc.nombre_pdf),'identidad.pdf');
    assert.equal(await repo.identityPdfClient(22,11),undefined,'Otro cliente no puede leer el PDF ajeno.');
    assert.equal(await repo.identityPdfVisitor('visitor-hash',11),undefined,'Un visitante no puede leer el PDF de una sesión registrada.');

    const users=new Map([[1,{id:1,rol_id:1}],[21,{id:21,rol_id:2}],[22,{id:22,rol_id:2}],[31,{id:31,rol_id:3}]]);
    const guards=(...roles)=>[(req,res,next)=>{const user=users.get(Number(req.get('x-test-user')));if(!user)return res.status(401).json({ok:false});if(!roles.includes(user.rol_id))return res.status(403).json({ok:false});req.usuario=user;next();}];
    const app=express();app.use('/api/administrativo',createRouter({controller:createController({repo}),guards}));
    const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
    t.after(()=>new Promise(resolve=>server.close(resolve)));
    const url=`http://127.0.0.1:${server.address().port}/api/administrativo/conversacion/documento-identidad/11`;
    const own=await fetch(url,{headers:{'x-test-user':'21'}});assert.equal(own.status,200);assert.match(own.headers.get('content-type')||'',/application\/pdf/);assert.equal(Buffer.from(await own.arrayBuffer()).subarray(0,4).toString(),'%PDF');
    const other=await fetch(url,{headers:{'x-test-user':'22'}});assert.equal(other.status,404);
    const pharmacy=await fetch(url,{headers:{'x-test-user':'31'}});assert.equal(pharmacy.status,403);
    const admin=await fetch(`http://127.0.0.1:${server.address().port}/api/administrativo/atenciones/11/documento-identidad`,{headers:{'x-test-user':'1'}});
    assert.equal(admin.status,200,'Administración conserva el acceso existente al PDF.');
    assert.equal(Buffer.from(await admin.arrayBuffer()).subarray(0,4).toString(),'%PDF');
});
