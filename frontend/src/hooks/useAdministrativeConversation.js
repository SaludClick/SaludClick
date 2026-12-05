import {useEffect,useRef,useState} from 'react';
import {clearVisitorSession,connectAdministrative,newMessageKey,visitorSession} from '../../public/js/administrative-transport.js';

export function useAdministrativeConversation(visible=true){
    const [identity,setIdentity]=useState(null),[checking,setChecking]=useState(true);
    const [messages,setMessages]=useState([]),[conversation,setConversation]=useState(null),[error,setError]=useState('');
    const [sending,setSending]=useState(false),[connected,setConnected]=useState(false),[hasOlder,setHasOlder]=useState(false),[pendingContent,setPendingContent]=useState('');
    const [revoked,setRevoked]=useState(false),[revoking,setRevoking]=useState(false);
    const [identityRequest,setIdentityRequest]=useState(null);
    const [readyContext,setReadyContext]=useState(null);
    const [resetCount,setResetCount]=useState(0);
    const context=useRef(null),visibleRef=useRef(visible),readIdentity=useRef(null);
    visibleRef.current=visible;
    useEffect(()=>{
        let active=true,read=()=>{};
        Promise.all([import('../../public/js/auth.js'),import('../../public/js/api.js')]).then(([auth,api])=>{
            read=()=>{
                if(!active)return;
                const user=auth.getCurrentUser(),token=auth.getToken(),role=Number(user?.rol_id??user?.rol);
                const visitor=!token,guest=visitor?visitorSession():null;
                const signature=`${user?.id||''}:${role}:${token||guest?.token||''}`;
                const guestApi={apiFetch:async(path,options={},responseType='json')=>{const response=await fetch(api.apiUrl(path),{...options,headers:{'Content-Type':'application/json',Authorization:'Vitalix '+guest.token}});if(response.ok&&responseType==='blob')return response.blob();const data=await response.json();if(!response.ok||data.ok===false)throw Object.assign(new Error(data.mensaje||'No fue posible contactar con Administracion.'),{status:response.status});return data;}};
                setIdentity(old=>old?.signature===signature?old:{signature,id:Number(user?.id),name:user?.nombre||'Cliente',enabled:visitor||(role===2&&!!token),visitor,visitorToken:guest?.token,auth,api:visitor?guestApi:api});setChecking(false);
            };
            readIdentity.current=read;
            read();for(const event of ['storage','focus','pageshow'])window.addEventListener(event,read);
        }).catch(()=>{if(active)setChecking(false);});
        return()=>{active=false;for(const event of ['storage','focus','pageshow'])window.removeEventListener(event,read);};
    },[]);
    useEffect(()=>{
        setMessages([]);setConversation(null);setError('');setConnected(false);setSending(false);setHasOlder(false);setPendingContent('');setRevoked(false);setRevoking(false);setIdentityRequest(null);
        if(!identity?.enabled){context.current=null;return;}
        let active=true,socket,connecting=false;
        const key=`saludclick_admin_pending_v1:${identity.visitor?identity.visitorToken:identity.id}`;
        /** @type {(request: unknown, key: string) => Promise<unknown>} */
        const sendIdentityPlaceholder = async () => false;
        const ctx={identity,key,map:new Map(),caseId:null,pending:null,sending:false,syncing:false,resync:false,readMarker:'',initialized:false,older:false,revoked:false,revoking:false,socket:null,revoke:async()=>false,sendIdentity:sendIdentityPlaceholder,openIdentityPdf:async()=>false};
        context.current=ctx;
        try{const pending=JSON.parse(sessionStorage.getItem(key)||'null');if(pending&&typeof pending.content==='string'&&pending.content.length<=2000&&typeof pending.key==='string'){ctx.pending=pending;setPendingContent(pending.content);}}catch{/* A draft can still be retained in memory when storage is unavailable. */}
        const current=()=>active&&context.current===ctx&&!ctx.finished;
        const conversationPath='/api/administrativo/'+(identity.visitor?'visitante/conversacion':'vitalix/conversacion');
        function resetAttended(caso){
            if(caso?.estado!=='RESUELTA'&&!(caso?.estado==='CERRADA'&&caso.resuelta_at))return false;
            if(ctx.attended===caso.id)return true;
            ctx.attended=caso.id;
            ctx.map.clear();ctx.caseId=null;ctx.pending=null;ctx.initialized=false;ctx.readMarker='';
            setMessages([]);setConversation(null);setIdentityRequest(null);setHasOlder(false);setPendingContent('');setError('');
            let alreadyReset=false;
            try{
                const marker=key+':atendida';
                alreadyReset=sessionStorage.getItem(marker)===String(caso.id);
                sessionStorage.removeItem(key);
                if(!identity.visitor)sessionStorage.setItem(marker,String(caso.id));
            }catch{}
            if(!alreadyReset)setResetCount(n=>n+1);
            if(identity.visitor){
                ctx.finished=true;ctx.socket?.disconnect();clearVisitorSession(identity.visitorToken);
                readIdentity.current?.();
            }
            return true;
        }
        ctx.openIdentityPdf=async caseId=>{
            if(!current()||ctx.revoked)return false;
            const preview=window.open('about:blank','_blank');
            if(!preview)throw new Error('Permite ventanas emergentes para visualizar el PDF.');
            preview.opener=null;
            try{
                const path=identity.visitor
                    ?`/api/administrativo/visitante/conversacion/documento-identidad/${encodeURIComponent(caseId)}`
                    :`/api/administrativo/conversacion/documento-identidad/${encodeURIComponent(caseId)}`;
                const file=await identity.api.apiFetch(path,{},'blob');
                const url=URL.createObjectURL(new Blob([file],{type:'application/pdf'}));
                preview.location.replace(url);setTimeout(()=>URL.revokeObjectURL(url),60000);return true;
            }catch(error){preview.close();if(current())setError(error.message);return false;}
        };
        const paint=()=>{if(current())setMessages([...ctx.map.values()].sort((a,b)=>a.id-b.id));};
        ctx.sync=async()=>{
            if(!current()||ctx.revoked)return;if(ctx.syncing){ctx.resync=true;return;}ctx.syncing=true;
            try{
                const caseId=ctx.caseId;
                const data=await identity.api.apiFetch(conversationPath);
                if(!current()||ctx.revoked)return;
                if(caseId!==ctx.caseId){ctx.resync=true;return;}
                if(resetAttended(data.caso))return;
                if(data.caso&&ctx.caseId!==data.caso.id){ctx.map.clear();ctx.initialized=false;ctx.readMarker='';}
                if(data.caso||!ctx.caseId)setIdentityRequest(data.solicitud_identidad??null);
                if(data.caso){ctx.caseId=data.caso.id;setConversation(data.caso);if(identity.visitor&&!socket&&!connecting){connecting=true;connectAdministrative(()=>ctx.sync(),value=>{if(current())setConnected(value);},identity.visitorToken).then(value=>{connecting=false;if(!current()||ctx.revoked)value?.disconnect();else{socket=value;ctx.socket=value;}});}}
                for(const message of data.mensajes||[])ctx.map.set(message.id,message);
                if(!ctx.initialized){ctx.older=!!data.hayAnteriores;setHasOlder(ctx.older);ctx.initialized=true;}paint();
                if(!ctx.pending)setError('');
                const latest=Math.max(0,...ctx.map.keys()),marker=`${ctx.caseId}:${latest}`;
                if(ctx.caseId&&latest&&marker!==ctx.readMarker&&visibleRef.current&&!document.hidden){
                    ctx.readMarker=marker;
                    try{await Promise.resolve(identity.api.apiFetch(identity.visitor?'/api/administrativo/visitante/leido':`/api/administrativo/atenciones/${ctx.caseId}/leido`,{method:'POST',body:JSON.stringify({hasta:latest})}));}catch{ctx.readMarker='';}
                }
            }catch(e){if(current())setError(e.message);}
            finally{ctx.syncing=false;if(ctx.resync&&current()){ctx.resync=false;await ctx.sync();}}
        };
        const messagePath=identity.visitor?'/api/administrativo/visitante/mensajes':'/api/administrativo/vitalix/mensajes';
        ctx.sendIdentity=async(request,key)=>{
            if(!current()||ctx.revoked||ctx.sending)return false;
            ctx.sending=true;setSending(true);
            try{
                const data=await identity.api.apiFetch(messagePath,{method:'POST',body:JSON.stringify({
                    contenido:'Documento PDF adjunto.',idempotency_key:key,solicitud_identidad:request
                })});
                if(!current()||ctx.revoked)return false;
                if(resetAttended(data.caso))return false;
                ctx.caseId=data.caso.id;setConversation(data.caso);
                setIdentityRequest(data.solicitud_identidad);
                if(data.mensaje){
                    ctx.map.set(data.mensaje.id,{...data.mensaje,nombre:identity.visitor?'Visitante':identity.name,rol_id:identity.visitor?0:2});
                    paint();
                }
                await ctx.sync();
                return data;
            }catch(error){if(error.status===409)await ctx.sync();throw error;}
            finally{ctx.sending=false;if(current())setSending(false);}
        };
        ctx.send=async(content)=>{
            if(!current()||ctx.revoked||ctx.sending)return false;ctx.sending=true;setSending(true);setError('');
            const pending=ctx.pending?.content===content?ctx.pending:{key:newMessageKey(),content};ctx.pending=pending;setPendingContent(pending.content);
            try{sessionStorage.setItem(key,JSON.stringify(pending));}catch{/* The same request key remains available in memory. */}
            try{
                const data=await identity.api.apiFetch(messagePath,{method:'POST',body:JSON.stringify({contenido:content,idempotency_key:pending.key})});
                if(!current()||ctx.revoked)return false;
                if(resetAttended(data.caso))return false;
                ctx.caseId=data.caso.id;setConversation(data.caso);
                ctx.map.set(data.mensaje.id,{...data.mensaje,nombre:identity.visitor?'Visitante':identity.name,rol_id:identity.visitor?0:2});paint();
                ctx.pending=null;setPendingContent('');try{sessionStorage.removeItem(key);}catch{}
                await ctx.sync();return true;
            }catch(e){if(e.status===409)await ctx.sync();if(current()&&ctx.pending)setError(e.message+' Tu mensaje se conserva; puedes reintentar.');return false;}
            finally{ctx.sending=false;if(current())setSending(false);}
        };
        ctx.revoke=async()=>{
            if(!current()||!identity.visitor||ctx.revoked||ctx.revoking)return false;
            ctx.revoking=true;setRevoking(true);setError('');
            try{
                await identity.api.apiFetch('/api/administrativo/visitante/revocar',{method:'POST',body:JSON.stringify({})});
                if(!current())return false;
                ctx.revoked=true;ctx.socket?.disconnect();clearVisitorSession(identity.visitorToken);setIdentityRequest(null);
                setRevoked(true);setConnected(false);setError('');return true;
            }catch(error){if(current())setError(error.message);return false;}
            finally{ctx.revoking=false;if(current())setRevoking(false);}
        };
        ctx.loadOlder=async()=>{
            if(!ctx.caseId||!ctx.map.size||!current()||ctx.revoked)return;
            try{
                const caseId=ctx.caseId;
                const data=await identity.api.apiFetch(`${conversationPath}?antes=${Math.min(...ctx.map.keys())}`);
                if(!current()||ctx.revoked||ctx.caseId!==caseId||data.caso?.id!==caseId||resetAttended(data.caso))return;
                for(const m of data.mensajes)ctx.map.set(m.id,m);ctx.older=!!data.hayAnteriores;setHasOlder(ctx.older);paint();
            }catch(e){if(current())setError(e.message);}
        };
        ctx.sync();
        setReadyContext(identity);
        if(!identity.visitor)connectAdministrative(()=>ctx.sync(),value=>{if(current())setConnected(value);}).then(value=>{if(!current())value?.disconnect();else socket=value;});
        const timer=setInterval(()=>{if(!document.hidden)ctx.sync();},5000);
        const focus=()=>{if(!document.hidden)ctx.sync();};document.addEventListener('visibilitychange',focus);
        return()=>{active=false;clearInterval(timer);socket?.disconnect();document.removeEventListener('visibilitychange',focus);if(context.current===ctx)context.current=null;};
    },[identity]);
    useEffect(()=>{if(visible)context.current?.sync?.();},[visible]);
    return {resetCount,eligible:!!identity?.enabled,enabled:!!identity?.enabled&&!!(conversation||pendingContent||sending),operational:!!identity?.enabled&&readyContext===identity&&!revoked,checking,messages,conversation,error,sending,connected,hasOlder,pendingContent,identityRequest,userId:identity?.visitor?null:identity?.id,visitor:!!identity?.visitor,revoked,revoking,revoke:()=>context.current?.revoke?.()??Promise.resolve(false),send:content=>context.current?.send(content)??Promise.resolve(false),sendIdentity:(request,key)=>context.current?.sendIdentity(request,key)??Promise.resolve(false),openIdentityPdf:caseId=>context.current?.openIdentityPdf?.(caseId)??Promise.resolve(false),sync:()=>context.current?.sync?.(),loadOlder:()=>context.current?.loadOlder?.()};
}
