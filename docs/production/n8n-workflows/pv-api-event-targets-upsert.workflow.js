import { workflow, node, trigger, ifElse, expr, newCredential } from '@n8n/workflow-sdk';

const headers = {
  entries: [
    { name: 'Content-Type', value: 'application/json; charset=utf-8' },
    { name: 'Cache-Control', value: 'no-store' },
  ],
};

const webhook = trigger({
  type: 'n8n-nodes-base.webhook',
  version: 2.1,
  config: {
    name: 'POST /portal-v1/events/targets/upsert',
    position: [180, 220],
    parameters: {
      httpMethod: 'POST',
      path: 'portal-v1/events/targets/upsert',
      authentication: 'none',
      responseMode: 'responseNode',
      options: {
        allowedOrigins: 'https://portal-warga.vercel.app,http://localhost:5173,http://127.0.0.1:5173',
        ignoreBots: true,
      },
    },
  },
});

const extract = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Extract App Token',
    position: [460, 220],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const x=$input.first()?.json??{},b=x.body??{},h=x.headers??{},now=new Date().toISOString(),request_id=h['x-request-id']||h['X-Request-Id']||b.request_id||'event_targets_upsert_'+Date.now(),m=String(h['x-portal-authorization']||h['X-Portal-Authorization']||h.authorization||h.Authorization||'').match(/^Bearer\\s+(.+)$/i),fail=(statusCode,code,message,details={})=>({statusCode,response:{ok:false,data:null,error:{code,message,details},meta:{request_id,timestamp:now}}});
if(!m?.[1])return [{json:{valid:false,...fail(401,'UNAUTHORIZED','Sesi tidak ditemukan.')}}];
return [{json:{valid:true,token:m[1].trim(),body:b,request_id}}];`,
    },
  },
});

const tokenOk = ifElse({
  version: 2.3,
  config: {
    name: 'Token Present?',
    position: [720, 220],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ leftValue: expr('{{ $json.valid }}'), operator: { type: 'boolean', operation: 'true' }, rightValue: true }],
        combinator: 'and',
      },
    },
  },
});

const jwt = node({
  type: 'n8n-nodes-base.jwt',
  version: 1,
  config: {
    name: 'Verify App JWT',
    position: [1000, 100],
    onError: 'continueRegularOutput',
    parameters: {
      operation: 'verify',
      token: expr('{{ $json.token }}'),
      options: { complete: false, ignoreExpiration: false, ignoreNotBefore: false, clockTolerance: 30, algorithm: 'HS256' },
    },
    credentials: { jwtAuth: newCredential('PV App JWT') },
  },
});

const profile = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Fetch Actor Profile',
    position: [1280, 100],
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'getAll',
      tableId: 'profiles',
      returnAll: false,
      limit: 1,
      filterType: 'manual',
      matchType: 'allFilters',
      filters: { conditions: [{ keyName: 'id', condition: 'eq', keyValue: expr('{{ $json.payload ? $json.payload.sub : $json.sub }}') }] },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const validate = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Authorize Admin and Validate Targets',
    position: [1560, 100],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const p=$input.first()?.json??{},r=$items('Extract App Token',0,0)?.[0]?.json??{},j=$items('Verify App JWT',0,0)?.[0]?.json??{},q=j.payload&&typeof j.payload==='object'?j.payload:j,now=new Date().toISOString(),id=r.request_id||'event_targets_upsert_'+Date.now(),fail=(statusCode,code,message,details={})=>({allowed:false,statusCode,response:{ok:false,data:null,error:{code,message,details},meta:{request_id:id,timestamp:now}}}),b=r.body??{},event_id=b.event_id??'',uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
if(q.iss!=='portal-palm-village'||q.aud!=='portal-palm-village-web'||!q.sub)return [{json:fail(401,'INVALID_TOKEN','Sesi tidak valid.')}];
if(!p.id||p.is_active!==true||p.approval_status!=='approved'||(p.role!=='admin'&&p.role!=='bendahara'))return [{json:fail(403,'FORBIDDEN','Hanya Admin atau Bendahara aktif yang dapat mengatur target rumah event.')}];
if(!uuid.test(event_id))return [{json:fail(400,'VALIDATION_ERROR','event_id harus UUID yang valid.',{field:'event_id'})}];
if(!Array.isArray(b.targets)||b.targets.length===0)return [{json:fail(400,'VALIDATION_ERROR','targets wajib berupa array dan minimal berisi 1 unit.',{field:'targets'})}];
const normalizedTargets=[];
for(const row of b.targets){
  const unitId=Number(row?.unit_id);
  if(!Number.isInteger(unitId)||unitId<=0)return [{json:fail(400,'VALIDATION_ERROR','unit_id tidak valid.',{row})}];
  const isReset=row?.target_amount===null||row?.target_amount===undefined||row?.target_amount==='';
  let amount=null;
  if(!isReset){
    amount=Number(row.target_amount);
    if(!Number.isFinite(amount)||amount<0)return [{json:fail(400,'VALIDATION_ERROR','target_amount harus >= 0 atau null.',{unit_id:unitId})}];
  }
  const notes=typeof row?.notes==='string'&&row.notes.trim()?row.notes.trim():null;
  normalizedTargets.push({unit_id:unitId,target_amount:amount,notes});
}
return [{json:{allowed:true,event_id,targets:normalizedTargets,actor:{id:p.id,email:p.email??null},request_id:id}}];`,
    },
  },
});

const allowed = ifElse({
  version: 2.3,
  config: {
    name: 'Admin Authorized?',
    position: [1840, 100],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ leftValue: expr('{{ $json.allowed }}'), operator: { type: 'boolean', operation: 'true' }, rightValue: true }],
        combinator: 'and',
      },
    },
  },
});

const fetchEvent = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Fetch Event',
    position: [2120, 20],
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'getAll',
      tableId: 'events',
      returnAll: false,
      limit: 1,
      filterType: 'manual',
      matchType: 'allFilters',
      filters: { conditions: [{ keyName: 'id', condition: 'eq', keyValue: expr('{{ $json.event_id }}') }] },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const fetchUnits = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Fetch Units',
    position: [2400, 20],
    executeOnce: true,
    alwaysOutputData: true,
    parameters: { resource: 'row', operation: 'getAll', tableId: 'units', returnAll: true, filterType: 'none' },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const fetchExistingTargets = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Fetch Existing Targets',
    position: [2680, 20],
    executeOnce: true,
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'getAll',
      tableId: 'event_unit_targets',
      returnAll: true,
      filterType: 'manual',
      matchType: 'allFilters',
      filters: { conditions: [{ keyName: 'event_id', condition: 'eq', keyValue: expr("{{ $items('Authorize Admin and Validate Targets', 0, 0)[0].json.event_id }}") }] },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const buildMutations = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Build Target Mutations',
    position: [2960, 20],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const ctx=$items('Authorize Admin and Validate Targets',0,0)?.[0]?.json??{};
const ev=$items('Fetch Event',0,0).map(i=>i.json||{}).find(r=>r.id)||null;
const units=$items('Fetch Units',0,0).map(i=>i.json||{}).filter(u=>u.id&&u.id!==5&&u.block!=='Z_DEMO'&&!String(u.unit_number||'').includes('DEMO_HIDDEN'));
const existing=$items('Fetch Existing Targets',0,0).map(i=>i.json||{}).filter(t=>t.id);
const now=new Date().toISOString();
const fail=(statusCode,code,message,details={})=>({ready:false,statusCode,response:{ok:false,data:null,error:{code,message,details},meta:{request_id:ctx.request_id,timestamp:now}}});
if(!ev||ev.deleted_at)return [{json:fail(404,'NOT_FOUND','Event tidak ditemukan.')}];
const validUnitIds=new Set(units.map(u=>Number(u.id)));
const existingByUnit=new Map(existing.map(t=>[Number(t.unit_id),t]));
const deduped=new Map();
for(const item of (ctx.targets||[])){
  if(!validUnitIds.has(Number(item.unit_id)))return [{json:fail(400,'VALIDATION_ERROR','Unit rumah tidak ditemukan atau tidak valid.',{unit_id:item.unit_id})}];
  deduped.set(Number(item.unit_id),item);
}
const deletes=[],updates=[],creates=[];
for(const [unitId,item] of deduped.entries()){
  const ex=existingByUnit.get(unitId);
  if(item.target_amount===null){
    if(ex)deletes.push({id:ex.id,unit_id:unitId});
  }else if(ex){
    updates.push({id:ex.id,event_id:ev.id,unit_id:unitId,target_amount:item.target_amount,notes:item.notes,updated_by:ctx.actor.id});
  }else{
    creates.push({event_id:ev.id,unit_id:unitId,target_amount:item.target_amount,notes:item.notes,updated_by:ctx.actor.id});
  }
}
return [{json:{ready:true,event_id:ev.id,actor:ctx.actor,request_id:ctx.request_id,deletes,updates,creates}}];`,
    },
  },
});

const readyOk = ifElse({
  version: 2.3,
  config: {
    name: 'Mutations Ready?',
    position: [3240, 20],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ leftValue: expr('{{ $json.ready }}'), operator: { type: 'boolean', operation: 'true' }, rightValue: true }],
        combinator: 'and',
      },
    },
  },
});

const hasDeletes = ifElse({
  version: 2.3,
  config: {
    name: 'Has Deletes?',
    position: [3520, -40],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ leftValue: expr('{{ $json.deletes.length > 0 }}'), operator: { type: 'boolean', operation: 'true' }, rightValue: true }],
        combinator: 'and',
      },
    },
  },
});

const expandDeletes = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Expand Deletes',
    position: [3800, -140],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const list=$items('Build Target Mutations',0,0)?.[0]?.json?.deletes??[];
return list.map(d=>({json:d}));`,
    },
  },
});

const deleteTarget = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Delete Target Row',
    position: [4060, -140],
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'delete',
      tableId: 'event_unit_targets',
      filterType: 'manual',
      matchType: 'allFilters',
      filters: { conditions: [{ keyName: 'id', condition: 'eq', keyValue: expr('{{ $json.id }}') }] },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const prepUpdates = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Prepare Updates',
    position: [4340, -40],
    executeOnce: true,
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const ctx=$items('Build Target Mutations',0,0)?.[0]?.json??{};
return [{json:{updates:ctx.updates??[],creates:ctx.creates??[],event_id:ctx.event_id}}];`,
    },
  },
});

const hasUpdates = ifElse({
  version: 2.3,
  config: {
    name: 'Has Updates?',
    position: [4600, -40],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ leftValue: expr('{{ $json.updates.length > 0 }}'), operator: { type: 'boolean', operation: 'true' }, rightValue: true }],
        combinator: 'and',
      },
    },
  },
});

const expandUpdates = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Expand Updates',
    position: [4880, -140],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const list=$items('Build Target Mutations',0,0)?.[0]?.json?.updates??[];
return list.map(u=>({json:u}));`,
    },
  },
});

const updateTarget = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Update Target Row',
    position: [5140, -140],
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'update',
      tableId: 'event_unit_targets',
      filterType: 'manual',
      matchType: 'allFilters',
      filters: { conditions: [{ keyName: 'id', condition: 'eq', keyValue: expr('{{ $json.id }}') }] },
      dataToSend: 'defineBelow',
      fieldsUi: {
        fieldValues: [
          { fieldId: 'target_amount', fieldValue: expr('{{ $json.target_amount }}') },
          { fieldId: 'notes', fieldValue: expr('{{ $json.notes }}') },
          { fieldId: 'updated_by', fieldValue: expr('{{ $json.updated_by }}') },
        ],
      },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const prepCreates = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Prepare Creates',
    position: [5420, -40],
    executeOnce: true,
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const ctx=$items('Build Target Mutations',0,0)?.[0]?.json??{};
return [{json:{creates:ctx.creates??[],event_id:ctx.event_id}}];`,
    },
  },
});

const hasCreates = ifElse({
  version: 2.3,
  config: {
    name: 'Has Creates?',
    position: [5680, -40],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ leftValue: expr('{{ $json.creates.length > 0 }}'), operator: { type: 'boolean', operation: 'true' }, rightValue: true }],
        combinator: 'and',
      },
    },
  },
});

const expandCreates = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Expand Creates',
    position: [5960, -140],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const list=$items('Build Target Mutations',0,0)?.[0]?.json?.creates??[];
return list.map(c=>({json:c}));`,
    },
  },
});

const createTarget = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Create Target Row',
    position: [6220, -140],
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'create',
      tableId: 'event_unit_targets',
      dataToSend: 'defineBelow',
      fieldsUi: {
        fieldValues: [
          { fieldId: 'event_id', fieldValue: expr('{{ $json.event_id }}') },
          { fieldId: 'unit_id', fieldValue: expr('{{ $json.unit_id }}') },
          { fieldId: 'target_amount', fieldValue: expr('{{ $json.target_amount }}') },
          { fieldId: 'notes', fieldValue: expr('{{ $json.notes }}') },
          { fieldId: 'updated_by', fieldValue: expr('{{ $json.updated_by }}') },
        ],
      },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const fetchFinalTargets = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Fetch Final Targets',
    position: [6500, -40],
    executeOnce: true,
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'getAll',
      tableId: 'event_unit_targets',
      returnAll: true,
      filterType: 'manual',
      matchType: 'allFilters',
      filters: { conditions: [{ keyName: 'event_id', condition: 'eq', keyValue: expr("{{ $items('Build Target Mutations', 0, 0)[0].json.event_id }}") }] },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const buildAudit = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Build Target Upsert Audit',
    position: [6780, -40],
    executeOnce: true,
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const ctx=$items('Build Target Mutations',0,0)?.[0]?.json??{};
const targets=$items('Fetch Final Targets',0,0).map(i=>i.json||{}).filter(t=>t.id);
return [{json:{targets,request_id:ctx.request_id,audit:{actor_id:ctx.actor?.id??null,actor_email:ctx.actor?.email??null,entity_id:ctx.event_id,metadata:{event_id:ctx.event_id,created_count:(ctx.creates||[]).length,updated_count:(ctx.updates||[]).length,deleted_count:(ctx.deletes||[]).length}}}}];`,
    },
  },
});

const audit = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Audit Target Upsert',
    position: [7060, -40],
    onError: 'continueRegularOutput',
    parameters: {
      resource: 'row',
      operation: 'create',
      tableId: 'audit_logs',
      dataToSend: 'defineBelow',
      fieldsUi: {
        fieldValues: [
          { fieldId: 'actor_id', fieldValue: expr('{{ $json.audit.actor_id }}') },
          { fieldId: 'actor_email', fieldValue: expr('{{ $json.audit.actor_email }}') },
          { fieldId: 'action', fieldValue: 'event_target.upsert' },
          { fieldId: 'entity_type', fieldValue: 'event' },
          { fieldId: 'entity_id', fieldValue: expr('{{ $json.audit.entity_id }}') },
          { fieldId: 'metadata', fieldValue: expr('{{ $json.audit.metadata }}') },
        ],
      },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const buildResponse = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Build Upsert Response',
    position: [7340, -40],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const audit=$input.first()?.json??{},ctx=$items('Build Target Upsert Audit',0,0)?.[0]?.json??{};
return [{json:{statusCode:200,response:{ok:true,data:{targets:ctx.targets,audit_id:audit.id??null},error:null,meta:{request_id:ctx.request_id,timestamp:new Date().toISOString()}}}}];`,
    },
  },
});

const respond = node({
  type: 'n8n-nodes-base.respondToWebhook',
  version: 1.5,
  config: {
    name: 'Respond Target Upsert',
    position: [7620, -40],
    parameters: { respondWith: 'json', responseBody: expr('{{ $json.response }}'), options: { responseCode: expr('{{ $json.statusCode }}'), responseHeaders: headers } },
  },
});

const respondError = node({
  type: 'n8n-nodes-base.respondToWebhook',
  version: 1.5,
  config: {
    name: 'Respond Error',
    position: [2120, 260],
    parameters: { respondWith: 'json', responseBody: expr('{{ $json.response }}'), options: { responseCode: expr('{{ $json.statusCode }}'), responseHeaders: headers } },
  },
});

export default workflow('pv-api-event-targets-upsert', 'PV API - Event Targets Upsert')
  .add(webhook)
  .to(extract)
  .to(tokenOk.onTrue(
    jwt.to(profile).to(validate).to(allowed.onTrue(
      fetchEvent.to(fetchUnits).to(fetchExistingTargets).to(buildMutations).to(readyOk.onTrue(
        hasDeletes.onTrue(expandDeletes.to(deleteTarget).to(prepUpdates)).onFalse(prepUpdates),
      ).onFalse(respondError)),
    ).onFalse(respondError)),
  ).onFalse(respondError));

prepUpdates.to(hasUpdates.onTrue(expandUpdates.to(updateTarget).to(prepCreates)).onFalse(prepCreates));
prepCreates.to(hasCreates.onTrue(expandCreates.to(createTarget).to(fetchFinalTargets)).onFalse(fetchFinalTargets));
fetchFinalTargets.to(buildAudit).to(audit).to(buildResponse).to(respond);
