import 'dotenv/config';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { pool, initDatabase } from './db.js';
import { McpRuntime } from './mcp/runtime.js';
import { validateRemoteEndpoint, validateSecretEnvName, assertPublicEndpoint } from './mcp/policy.js';
import { hashPassword, verifyPassword, hashToken, createSessionToken } from './auth.js';
import { PERMISSIONS, canRequestTool, requiresHumanApproval, validateToolRequest } from './mcp/permissions.js';
import { canEditCampaign, canReviewCampaign, canSubmitCampaign } from './campaigns/policy.js';
import { generateContentDraft } from './ai/content-studio.js';
import { scoreCommunityFit, validateResearchUrl } from './marketing/research.js';
import { calculatePerformance, validateMetricInput } from './analytics/performance.js';
import { verifyBridgeSignature, validateTelegramBridgeEvent, payloadHash } from './integrations/telegram-bridge.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = Fastify({ logger: { level: process.env.LOG_LEVEL || 'info' }, bodyLimit: 256 * 1024, trustProxy: process.env.TRUST_PROXY === 'true' });
const port = Number.parseInt(process.env.PORT || '3000', 10);
const host = process.env.HOST || '127.0.0.1';

const origins = (process.env.CORS_ORIGINS || '').split(',').map(x => x.trim()).filter(Boolean);
const runtime = new McpRuntime({ logger: app.log });

await app.register(helmet, { contentSecurityPolicy: false });
await app.register(cors, { origin(origin, cb) { if (!origin || origins.includes(origin)) return cb(null, true); cb(new Error('Origin not allowed'), false); }, methods: ['GET','POST','PATCH','DELETE'], allowedHeaders: ['Authorization','Content-Type'] });
await app.register(rateLimit, { max: 120, timeWindow: '1 minute' });
await app.register(fastifyStatic, { root: path.resolve(here, '../public'), prefix: '/' });

const publicApiPaths = new Set(['/api/v1/auth/login','/api/v1/integrations/telegram/events']);
app.decorateRequest('user', null);
app.addHook('onRequest', async (req,reply)=>{
 if(req.url==='/health'||!req.url.startsWith('/api/')||publicApiPaths.has(req.url.split('?')[0]))return;
 if(!pool)return reply.code(503).send({error:'Database-backed identity is required; configure DATABASE_URL'});
 const m=/^Bearer\s+([A-Za-z0-9_-]{32,})$/i.exec(req.headers.authorization||'');
 if(!m)return reply.code(401).send({error:'Authentication required'});
 const {rows}=await pool.query('SELECT u.id,u.email,u.role FROM admin_sessions s JOIN admin_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now() AND u.is_active=true',[hashToken(m[1])]);
 if(!rows[0])return reply.code(401).send({error:'Invalid or expired session'});
 req.user=rows[0];
});
app.addHook('preHandler',async(req,reply)=>{
 const path=req.url.split('?')[0];
 if(!path.startsWith('/api/')||publicApiPaths.has(path)||path==='/api/v1/auth/me'||path==='/api/v1/auth/logout')return;
 if(req.user?.role==='viewer'&&!['GET','HEAD'].includes(req.method))return reply.code(403).send({error:'Insufficient role'});
 if(path.startsWith('/api/v1/mcp/') && !path.includes('/tools/') && !path.includes('/approvals') && !['owner','admin'].includes(req.user?.role))return reply.code(403).send({error:'Admin role required for MCP management'});
 if(path.includes('/approvals') && !['owner','admin'].includes(req.user?.role))return reply.code(403).send({error:'Admin role required to review approvals'});
 if(path.startsWith('/api/v1/campaigns/') && path.endsWith('/review') && !['owner','admin'].includes(req.user?.role))return reply.code(403).send({error:'Admin role required to review campaigns'});
 if(path.startsWith('/api/v1/marketing/channels') && req.method !== 'GET' && !['owner','admin'].includes(req.user?.role))return reply.code(403).send({error:'Admin role required to manage channel authorization'});
});
app.post('/api/v1/auth/login',{schema:{body:{type:'object',additionalProperties:false,required:['email','password'],properties:{email:{type:'string',format:'email',maxLength:254},password:{type:'string',minLength:1,maxLength:256}}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is not configured'});
 const {rows}=await pool.query('SELECT id,email,role,password_hash FROM admin_users WHERE lower(email)=lower($1) AND is_active=true',[req.body.email]);
 if(!rows[0]||!(await verifyPassword(req.body.password,rows[0].password_hash)))return reply.code(401).send({error:'Invalid credentials'});
 const token=createSessionToken();
 await pool.query("INSERT INTO admin_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '12 hours')",[rows[0].id,hashToken(token)]);
 return {token,tokenType:'Bearer',expiresIn:43200,user:{id:rows[0].id,email:rows[0].email,role:rows[0].role}};
});
app.get('/api/v1/auth/me',async req=>({user:req.user}));
app.post('/api/v1/auth/logout',async(req)=>{const m=/^Bearer\s+([A-Za-z0-9_-]{32,})$/i.exec(req.headers.authorization||'');if(m)await pool.query('DELETE FROM admin_sessions WHERE token_hash=$1',[hashToken(m[1])]);return{success:true};});
app.get('/health', async () => {
  let database = 'not-configured';
  if (pool) { try { await pool.query('SELECT 1'); database = 'ok'; } catch { database = 'error'; } }
  return { status: database === 'error' ? 'degraded' : 'ok', database, service: 'ioapimarket-api', timestamp: new Date().toISOString() };
});
app.get('/api/v1/overview', async () => {
  const mcpConnections = Number((await pool.query('SELECT count(*)::int AS n FROM mcp_connections')).rows[0].n);
  const counts = (await pool.query("SELECT count(*) FILTER (WHERE status='draft')::int AS drafts, count(*) FILTER (WHERE status='pending_approval')::int AS \"pendingApproval\", count(*) FILTER (WHERE status='published')::int AS published FROM campaigns")).rows[0];
  return { service: 'IO API Market', environment: process.env.NODE_ENV || 'development', persistence: 'postgresql', mcpConnections, campaigns: counts };
});


app.post('/api/v1/content/generate', { schema: { body: { type:'object',additionalProperties:false,required:['productName','objective','platform','audience','language','format'],properties:{campaignId:{type:'string',format:'uuid'},productName:{type:'string',minLength:2,maxLength:120},productDescription:{type:'string',maxLength:2000},objective:{type:'string',minLength:5,maxLength:1000},platform:{type:'string',enum:['telegram','discord','x','reddit','other']},audience:{type:'string',minLength:2,maxLength:300},tone:{type:'string',maxLength:100},language:{type:'string',enum:['English','Indonesian','Bilingual']},format:{type:'string',enum:['educational_post','product_intro','community_announcement','short_thread','partner_pitch']},facts:{type:'array',maxItems:20,items:{type:'string',maxLength:500}}} } } }, async(req,reply)=>{
  if(req.body.campaignId){const found=await pool.query('SELECT id,status,created_by FROM campaigns WHERE id=$1',[req.body.campaignId]);const campaign=found.rows[0];if(!campaign)return reply.code(404).send({error:'Campaign not found'});if(!canEditCampaign(req.user.role,campaign.created_by,req.user.id,campaign.status))return reply.code(403).send({error:'You cannot attach content to this campaign'});}
  try{
    const output=await generateContentDraft(req.body);
    const saved=await pool.query('INSERT INTO content_studio_drafts(campaign_id,created_by,platform,input,output,model) VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6) RETURNING id,campaign_id,platform,output,model,status,created_at',[req.body.campaignId||null,req.user.id,req.body.platform,JSON.stringify(req.body),JSON.stringify(output),output.model]);
    await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'content.draft.generated','content_draft',$2,$3::jsonb)",[req.user.id,saved.rows[0].id,JSON.stringify({platform:req.body.platform,model:output.model})]);return reply.code(201).send(saved.rows[0]);
  }catch(error){if(error.code==='AI_PROVIDER_NOT_CONFIGURED')return reply.code(503).send({error:error.message,code:error.code});if(error.code==='AI_RATE_LIMITED')return reply.code(429).send({error:'AI provider rate limit reached',code:error.code});if(error.code?.startsWith('AI_'))return reply.code(502).send({error:error.message,code:error.code});throw error;}
});
app.get('/api/v1/content/drafts',async req=>{const {rows}=await pool.query("SELECT d.id,d.campaign_id,d.platform,d.output,d.model,d.status,d.created_at,u.email AS created_by_email FROM content_studio_drafts d JOIN admin_users u ON u.id=d.created_by WHERE d.created_by=$1 OR $2 IN ('owner','admin') ORDER BY d.created_at DESC LIMIT 100",[req.user.id,req.user.role]);return{items:rows};});
app.post('/api/v1/content/drafts/:id/apply',async(req,reply)=>{
 const client=await pool.connect();try{await client.query('BEGIN');
 const found=await client.query('SELECT d.id,d.campaign_id,d.output,d.created_by,c.status,c.created_by AS campaign_creator FROM content_studio_drafts d LEFT JOIN campaigns c ON c.id=d.campaign_id WHERE d.id=$1 FOR UPDATE OF d',[req.params.id]);const draft=found.rows[0];
 if(!draft){await client.query('ROLLBACK');return reply.code(404).send({error:'Content draft not found'});}
 if(draft.created_by!==req.user.id&&!['owner','admin'].includes(req.user.role)){await client.query('ROLLBACK');return reply.code(403).send({error:'Only the creator or an admin may apply this content'});}
 if(!draft.campaign_id||!canEditCampaign(req.user.role,draft.campaign_creator,req.user.id,draft.status)){await client.query('ROLLBACK');return reply.code(409).send({error:'Attach this draft to an editable campaign before applying'});}
 const o=draft.output,content=[o.headline,o.body,o.callToAction,(o.hashtags||[]).join(' '),o.disclaimer].filter(Boolean).join('\n\n');
 await client.query('UPDATE campaigns SET content=$1,updated_at=now() WHERE id=$2',[content,draft.campaign_id]);await client.query("UPDATE content_studio_drafts SET status='applied',applied_at=now() WHERE id=$1",[req.params.id]);
 await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'content.draft.applied','campaign',$2,$3::jsonb)",[req.user.id,draft.campaign_id,JSON.stringify({contentDraftId:req.params.id})]);await client.query('COMMIT');return{success:true,campaignId:draft.campaign_id};
 }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}
});
app.get('/api/v1/research/communities',async req=>{const {rows}=await pool.query("SELECT id,platform,community_name,source_url,audience_size,topics,language,region,engagement_rate,notes,fit_score,fit_tier,status,created_at FROM research_communities WHERE created_by=$1 OR $2 IN ('owner','admin') ORDER BY fit_score DESC,created_at DESC LIMIT 200",[req.user.id,req.user.role]);return{items:rows};});
app.post('/api/v1/research/communities',{schema:{body:{type:'object',additionalProperties:false,required:['platform','communityName','sourceUrl','topics','language'],properties:{platform:{type:'string',enum:['telegram','discord','x','reddit','other']},communityName:{type:'string',minLength:2,maxLength:160},sourceUrl:{type:'string',minLength:10,maxLength:500},audienceSize:{type:'integer',minimum:0,maximum:100000000},topics:{type:'array',maxItems:30,items:{type:'string',minLength:1,maxLength:80}},language:{type:'string',minLength:2,maxLength:20},region:{type:'string',maxLength:80},engagementRate:{type:'number',minimum:0,maximum:100},notes:{type:'string',maxLength:2000}}}}},async(req,reply)=>{
 if(!validateResearchUrl(req.body.sourceUrl))return reply.code(400).send({error:'Community URL must be HTTPS without embedded credentials'});
 const score=scoreCommunityFit({topics:req.body.topics,audienceSize:req.body.audienceSize,engagementRate:req.body.engagementRate,language:req.body.language});
 const saved=await pool.query("INSERT INTO research_communities(created_by,platform,community_name,source_url,audience_size,topics,language,region,engagement_rate,notes,fit_score,fit_tier) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id,platform,community_name,source_url,audience_size,topics,language,region,engagement_rate,notes,fit_score,fit_tier,status,created_at",[req.user.id,req.body.platform,req.body.communityName,req.body.sourceUrl,req.body.audienceSize??null,req.body.topics,req.body.language,req.body.region||null,req.body.engagementRate??null,req.body.notes||null,score.score,score.tier]);
 await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'research.community.created','research_community',$2,$3::jsonb)",[req.user.id,saved.rows[0].id,JSON.stringify({fitScore:score.score,fitTier:score.tier})]);return reply.code(201).send({...saved.rows[0],score});
});
app.patch('/api/v1/research/communities/:id/status',{schema:{body:{type:'object',additionalProperties:false,required:['status'],properties:{status:{type:'string',enum:['candidate','contacted','partner','rejected']}}}}},async(req,reply)=>{
 const {rows}=await pool.query("UPDATE research_communities SET status=$1,updated_at=now() WHERE id=$2 AND (created_by=$3 OR $4 IN ('owner','admin')) RETURNING id,status",[req.body.status,req.params.id,req.user.id,req.user.role]);if(!rows[0])return reply.code(404).send({error:'Research candidate not found or not accessible'});
 await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'research.community.status_updated','research_community',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({status:req.body.status})]);return rows[0];
});



app.post('/api/v1/integrations/telegram/events',{schema:{body:{type:'object',additionalProperties:false,required:['eventId','type','campaignId','metricDate','metrics'],properties:{
 eventId:{type:'string',minLength:8,maxLength:128,pattern:'^[A-Za-z0-9._:-]+
 const {rows}=await pool.query("SELECT currency,count(DISTINCT campaign_id)::int AS campaigns,coalesce(sum(impressions),0)::text AS impressions,coalesce(sum(clicks),0)::text AS clicks,coalesce(sum(reactions),0)::text AS reactions,coalesce(sum(comments),0)::text AS comments,coalesce(sum(leads),0)::text AS leads,coalesce(sum(conversions),0)::text AS conversions,coalesce(sum(spend),0)::text AS spend,coalesce(sum(revenue),0)::text AS revenue FROM campaign_metrics WHERE metric_date>=CURRENT_DATE-29 GROUP BY currency ORDER BY currency");
 return {periodDays:30,byCurrency:rows.map(row=>({...row,...calculatePerformance(row)}))};
});
app.get('/api/v1/campaigns/:id/metrics',async(req,reply)=>{
 const found=await pool.query('SELECT id FROM campaigns WHERE id=$1',[req.params.id]);
 if(!found.rows[0])return reply.code(404).send({error:'Campaign not found'});
 const {rows}=await pool.query('SELECT id,campaign_id,metric_date,source,impressions,clicks,reactions,comments,leads,conversions,spend,revenue,currency,notes,created_at,updated_at FROM campaign_metrics WHERE campaign_id=$1 ORDER BY metric_date DESC LIMIT 180',[req.params.id]);
 return {items:rows.map(row=>({...row,...calculatePerformance(row)}))};
});

app.post('/api/v1/campaigns/:id/metrics',{schema:{body:{type:'object',additionalProperties:false,required:['metricDate'],properties:{
 metricDate:{type:'string',pattern:'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'},source:{type:'string',enum:['manual','telegram','discord','x','mcp']},
 impressions:{type:'integer',minimum:0,maximum:1000000000},clicks:{type:'integer',minimum:0,maximum:1000000000},
 reactions:{type:'integer',minimum:0,maximum:1000000000},comments:{type:'integer',minimum:0,maximum:1000000000},
 leads:{type:'integer',minimum:0,maximum:1000000000},conversions:{type:'integer',minimum:0,maximum:1000000000},
 spend:{type:'number',minimum:0,maximum:1000000000000},revenue:{type:'number',minimum:0,maximum:1000000000000},
 currency:{type:'string',pattern:'^[A-Z][A-Z][A-Z]$'},notes:{type:'string',maxLength:2000}
}}}},async(req,reply)=>{
 const campaign=(await pool.query('SELECT id,created_by FROM campaigns WHERE id=$1',[req.params.id])).rows[0];
 if(!campaign)return reply.code(404).send({error:'Campaign not found'});
 if(campaign.created_by!==req.user.id&&!['owner','admin'].includes(req.user.role))return reply.code(403).send({error:'Only the campaign creator or an admin can record metrics'});
 const input={...req.body},check=validateMetricInput(input);
 if(!check.valid)return reply.code(400).send({error:'Invalid metric values',field:check.field});
 const values=[req.params.id,input.metricDate,input.source||'manual',input.impressions||0,input.clicks||0,input.reactions||0,input.comments||0,input.leads||0,input.conversions||0,input.spend||0,input.revenue||0,input.currency||'USD',input.notes||null,req.user.id];
 const sql="INSERT INTO campaign_metrics(campaign_id,metric_date,source,impressions,clicks,reactions,comments,leads,conversions,spend,revenue,currency,notes,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT(campaign_id,metric_date,source) DO UPDATE SET impressions=EXCLUDED.impressions,clicks=EXCLUDED.clicks,reactions=EXCLUDED.reactions,comments=EXCLUDED.comments,leads=EXCLUDED.leads,conversions=EXCLUDED.conversions,spend=EXCLUDED.spend,revenue=EXCLUDED.revenue,currency=EXCLUDED.currency,notes=EXCLUDED.notes,updated_at=now() RETURNING id,campaign_id,metric_date,source,impressions,clicks,reactions,comments,leads,conversions,spend,revenue,currency,notes,created_at,updated_at";
 const saved=await pool.query(sql,values);
 await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'campaign.metrics.upserted','campaign_metric',$2,$3::jsonb)",[req.user.id,saved.rows[0].id,JSON.stringify({campaignId:req.params.id,date:input.metricDate,source:input.source||'manual'})]);
 return reply.code(201).send({...saved.rows[0],...calculatePerformance(saved.rows[0])});
});
app.get('/api/v1/campaigns', async (req, reply) => {
  const status = req.query.status;
  const allowed = ['draft','pending_approval','approved','scheduled','published','rejected','failed'];
  if (status && !allowed.includes(status)) return reply.code(400).send({ error: 'Invalid campaign status' });
  const values = [];
  let sql = 'SELECT c.id,c.title,c.objective,c.platform,c.external_channel_id,c.channel,c.status,c.content,c.created_by,c.approved_by,c.approved_at,c.created_at,c.updated_at,u.email AS created_by_email FROM campaigns c LEFT JOIN admin_users u ON u.id=c.created_by';
  if (status) { values.push(status); sql += ' WHERE c.status=$1'; }
  sql += ' ORDER BY c.created_at DESC LIMIT 100';
  const { rows } = await pool.query(sql, values);
  return { items: rows };
});

app.get('/api/v1/campaigns/:id', async (req, reply) => {
  const { rows } = await pool.query('SELECT c.*,u.email AS created_by_email FROM campaigns c LEFT JOIN admin_users u ON u.id=c.created_by WHERE c.id=$1', [req.params.id]);
  if (!rows[0]) return reply.code(404).send({ error: 'Campaign not found' });
  return rows[0];
});

app.post('/api/v1/campaigns', { schema: { body: {
  type: 'object', additionalProperties: false, required: ['title','platform','externalChannelId','content'],
  properties: {
    title: { type: 'string', minLength: 3, maxLength: 160 },
    objective: { type: 'string', maxLength: 1000 },
    platform: { type: 'string', enum: ['telegram','discord','x','reddit','other'] },
    externalChannelId: { type: 'string', minLength: 1, maxLength: 180 },
    content: { type: 'string', minLength: 1, maxLength: 12000 }
  }
}}}, async (req, reply) => {
  const { title, objective, platform, externalChannelId, content } = req.body;
  const { rows } = await pool.query(
    "INSERT INTO campaigns(title,objective,platform,external_channel_id,channel,content,created_by,status) VALUES($1,$2,$3,$4,$4,$5,$6,'draft') RETURNING id,title,objective,platform,external_channel_id,channel,content,status,created_by,created_at",
    [title, objective || null, platform, externalChannelId, content, req.user.id]
  );
  await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'campaign.created','campaign',$2,$3::jsonb)",
    [req.user.id, rows[0].id, JSON.stringify({ platform, externalChannelId })]);
  return reply.code(201).send(rows[0]);
});

app.patch('/api/v1/campaigns/:id', { schema: { body: {
  type: 'object', additionalProperties: false,
  properties: {
    title: { type: 'string', minLength: 3, maxLength: 160 },
    objective: { type: 'string', maxLength: 1000 },
    platform: { type: 'string', enum: ['telegram','discord','x','reddit','other'] },
    externalChannelId: { type: 'string', minLength: 1, maxLength: 180 },
    content: { type: 'string', minLength: 1, maxLength: 12000 }
  }
}}}, async (req, reply) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query('SELECT id,status,created_by FROM campaigns WHERE id=$1 FOR UPDATE', [req.params.id]);
    const campaign = found.rows[0];
    if (!campaign) { await client.query('ROLLBACK'); return reply.code(404).send({ error: 'Campaign not found' }); }
    if (!canEditCampaign(req.user.role, campaign.created_by, req.user.id, campaign.status)) {
      await client.query('ROLLBACK');
      return reply.code(403).send({ error: 'Only the creator or an admin may edit a draft or rejected campaign' });
    }
    const body = req.body;
    const updated = await client.query(
      'UPDATE campaigns SET title=COALESCE($2,title),objective=COALESCE($3,objective),platform=COALESCE($4,platform),external_channel_id=COALESCE($5,external_channel_id),channel=COALESCE($5,channel),content=COALESCE($6,content),updated_at=now() WHERE id=$1 RETURNING id,title,objective,platform,external_channel_id,content,status,updated_at',
      [req.params.id, body.title ?? null, body.objective ?? null, body.platform ?? null, body.externalChannelId ?? null, body.content ?? null]
    );
    await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'campaign.updated','campaign',$2,'{}'::jsonb)", [req.user.id, req.params.id]);
    await client.query('COMMIT');
    return updated.rows[0];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
});

app.post('/api/v1/campaigns/:id/submit', async (req, reply) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      'SELECT c.id,c.status,c.platform,c.external_channel_id,c.created_by,cp.permission_status,cp.verified_at FROM campaigns c LEFT JOIN channel_permissions cp ON cp.platform=c.platform AND cp.external_channel_id=c.external_channel_id WHERE c.id=$1 FOR UPDATE OF c',
      [req.params.id]
    );
    const campaign = found.rows[0];
    if (!campaign) { await client.query('ROLLBACK'); return reply.code(404).send({ error: 'Campaign not found' }); }
    if (campaign.created_by !== req.user.id && !['owner','admin'].includes(req.user.role)) { await client.query('ROLLBACK'); return reply.code(403).send({ error: 'Only the campaign creator or an admin may submit it' }); }
    if (!canSubmitCampaign(campaign.status, campaign.permission_status, campaign.verified_at)) {
      await client.query('ROLLBACK');
      return reply.code(409).send({ error: 'Campaign must be a draft and its channel must be admin-confirmed as authorized before review' });
    }
    const updated = await client.query("UPDATE campaigns SET status='pending_approval',updated_at=now() WHERE id=$1 RETURNING id,status,updated_at", [req.params.id]);
    await client.query("INSERT INTO approval_events(campaign_id,actor_id,action) VALUES($1,$2,'submitted')", [req.params.id, req.user.id]);
    await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'campaign.submitted','campaign',$2,'{}'::jsonb)", [req.user.id, req.params.id]);
    await client.query('COMMIT');
    return updated.rows[0];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
});

app.post('/api/v1/campaigns/:id/review', { schema: { body: {
  type: 'object', additionalProperties: false, required: ['decision'],
  properties: { decision: { type: 'string', enum: ['approved','rejected'] }, note: { type: 'string', maxLength: 1000 } }
}}}, async (req, reply) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query('SELECT id,status,created_by FROM campaigns WHERE id=$1 FOR UPDATE', [req.params.id]);
    const campaign = found.rows[0];
    if (!campaign) { await client.query('ROLLBACK'); return reply.code(404).send({ error: 'Campaign not found' }); }
    if (!canReviewCampaign(req.user.role, campaign.created_by, req.user.id, campaign.status)) {
      await client.query('ROLLBACK');
      return reply.code(409).send({ error: 'Campaign cannot be reviewed by this user in its current state' });
    }
    const nextStatus = req.body.decision;
    const updated = await client.query("UPDATE campaigns SET status=$1,approved_by=$2,approved_at=CASE WHEN $4 THEN now() ELSE NULL END,updated_at=now() WHERE id=$3 RETURNING id,status,approved_by,approved_at,updated_at",
      [nextStatus, req.user.id, req.params.id, nextStatus === 'approved']);
    await client.query('INSERT INTO approval_events(campaign_id,actor_id,action,note) VALUES($1,$2,$3,$4)',
      [req.params.id, req.user.id, nextStatus, req.body.note || null]);
    await client.query('INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,$2,$3,$4,$5::jsonb)',
      [req.user.id, 'campaign.' + nextStatus, 'campaign', req.params.id, JSON.stringify({ note: req.body.note || null })]);
    await client.query('COMMIT');
    return updated.rows[0];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
});

app.get('/api/v1/marketing/channels', async () => {
  const { rows } = await pool.query('SELECT id,platform,external_channel_id,display_name,permission_status,verified_at,verification_method,updated_at FROM channel_permissions ORDER BY platform,display_name');
  return { items: rows };
});

app.post('/api/v1/marketing/channels', { schema: { body: {
  type: 'object', additionalProperties: false, required: ['platform','externalChannelId','displayName','permissionStatus','confirmed'],
  properties: {
    platform: { type: 'string', enum: ['telegram','discord','x','reddit','other'] },
    externalChannelId: { type: 'string', minLength: 1, maxLength: 180 },
    displayName: { type: 'string', minLength: 1, maxLength: 160 },
    permissionStatus: { type: 'string', enum: ['unknown','bot_admin','partner_authorized','not_authorized'] },
    confirmed: { type: 'boolean' }
  }
}}}, async (req, reply) => {
  const authorized = ['bot_admin','partner_authorized'].includes(req.body.permissionStatus);
  if (authorized && req.body.confirmed !== true) return reply.code(400).send({ error: 'Explicit admin confirmation is required for an authorized channel' });
  const verifiedAt = authorized && req.body.confirmed ? new Date().toISOString() : null;
  const method = verifiedAt ? 'admin_attestation' : null;
  const { rows } = await pool.query(
    'INSERT INTO channel_permissions(platform,external_channel_id,display_name,permission_status,verified_at,verification_method) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(platform,external_channel_id) DO UPDATE SET display_name=EXCLUDED.display_name,permission_status=EXCLUDED.permission_status,verified_at=EXCLUDED.verified_at,verification_method=EXCLUDED.verification_method,updated_at=now() RETURNING id,platform,external_channel_id,display_name,permission_status,verified_at,verification_method',
    [req.body.platform, req.body.externalChannelId, req.body.displayName, req.body.permissionStatus, verifiedAt, method]
  );
  await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'marketing.channel.permission_updated','channel',$2,$3::jsonb)",
    [req.user.id, rows[0].id, JSON.stringify({ platform: req.body.platform, permissionStatus: req.body.permissionStatus, verificationMethod: method })]);
  return reply.code(200).send(rows[0]);
});

app.get('/api/v1/mcp/connections', async () => ({ items: runtime.listConnections() }));

app.post('/api/v1/mcp/connections', { schema: { body: {
  type:'object', additionalProperties:false, required:['name','transport','endpoint'],
  properties:{ name:{type:'string',minLength:2,maxLength:80}, transport:{type:'string',enum:['streamable-http']}, endpoint:{type:'string',minLength:8,maxLength:500}, secretEnv:{type:'string',pattern:'^MCP_SECRET_[A-Z0-9_]{1,64}$'} }
}}}, async (req, reply) => {
  const { name, transport, endpoint, secretEnv } = req.body;
  const policy = validateRemoteEndpoint(endpoint, process.env.MCP_ALLOWED_HOSTS || '');
  if (!policy.ok) return reply.code(400).send({ error: policy.error });
  if (secretEnv && (!validateSecretEnvName(secretEnv) || !process.env[secretEnv])) return reply.code(400).send({ error: 'Secret reference must name a configured MCP_SECRET_* environment variable' });
  const id = randomUUID(), createdAt = new Date().toISOString();
  if (pool) {
    await pool.query('INSERT INTO mcp_connections (id,name,transport,endpoint,secret_ref,enabled,status) VALUES ($1,$2,$3,$4,$5,false,$6)', [id,name,transport,endpoint,secretEnv || null,'registered']);
  }
  const item = runtime.register({ id,name,transport,endpoint,secretEnv:secretEnv || null,createdAt,status:'registered',enabled:false });
  return reply.code(201).send(item);
});
app.post('/api/v1/mcp/connections/:id/connect', async (req, reply) => {
  try {
    const result = await runtime.connect(req.params.id);
    if (pool) await pool.query('UPDATE mcp_connections SET status=$1, enabled=true, updated_at=now() WHERE id=$2', ['connected',req.params.id]);
    return result;
  } catch (error) {
    req.log.warn({ err:error }, 'MCP connect failed');
    if (pool) await pool.query('UPDATE mcp_connections SET status=$1, enabled=false, updated_at=now() WHERE id=$2', ['error',req.params.id]).catch(()=>{});
    return reply.code(502).send({ error:'MCP connection failed', detail:'Remote MCP server unavailable or rejected initialization' });
  }
});
app.post('/api/v1/mcp/connections/:id/disconnect', async (req, reply) => {
  const ok = await runtime.disconnect(req.params.id);
  if (!ok) return reply.code(404).send({ error:'MCP connection not found' });
  if (pool) await pool.query('UPDATE mcp_connections SET status=$1, enabled=false, updated_at=now() WHERE id=$2', ['disconnected',req.params.id]);
  return { success:true };
});
app.get('/api/v1/mcp/connections/:id/tools', async (req, reply) => {
  const tools = runtime.getTools(req.params.id);
  if (!tools) return reply.code(404).send({ error:'MCP connection not found' });
  return { items:tools };
});

app.get('/api/v1/mcp/connections/:id/permissions', async (req, reply) => {
  if (!pool) return reply.code(503).send({ error: 'Database is required for tool permissions' });
  const { rows } = await pool.query('SELECT tool_name,permission,requires_approval FROM mcp_tool_permissions WHERE connection_id=$1 ORDER BY tool_name', [req.params.id]);
  return { items: rows };
});
app.put('/api/v1/mcp/connections/:id/permissions/:toolName', { schema: { body: {
  type:'object', additionalProperties:false, required:['permission'],
  properties:{ permission:{type:'string',enum:PERMISSIONS}, requiresApproval:{type:'boolean'} }
}}}, async (req, reply) => {
  if (!pool) return reply.code(503).send({ error: 'Database is required for tool permissions' });
  const known = runtime.getTools(req.params.id);
  if (!known) return reply.code(404).send({ error: 'MCP connection not found' });
  if (!known.some(t => t.name === req.params.toolName)) return reply.code(404).send({ error: 'Tool not discovered on this connection' });
  const permission = req.body.permission;
  const requires = permission === 'publish' || permission === 'admin' ? true : (req.body.requiresApproval ?? true);
  const { rows } = await pool.query(`INSERT INTO mcp_tool_permissions(connection_id,tool_name,permission,requires_approval)
    VALUES($1,$2,$3,$4) ON CONFLICT(connection_id,tool_name) DO UPDATE SET permission=EXCLUDED.permission,requires_approval=EXCLUDED.requires_approval
    RETURNING tool_name,permission,requires_approval`, [req.params.id,req.params.toolName,permission,requires]);
  await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'mcp.permission.updated','mcp_tool',$2,$3::jsonb)", [req.user.id,req.params.toolName,JSON.stringify({connectionId:req.params.id,permission,requiresApproval:requires})]);
  return rows[0];
});
app.post('/api/v1/mcp/connections/:id/tools/:toolName/call', { schema:{ body:{type:'object',additionalProperties:false,properties:{arguments:{type:'object',default:{}}}} } }, async (req, reply) => {
  if (!pool) return reply.code(503).send({error:'Database is required for controlled tool execution'});
  const args = req.body?.arguments ?? {};
  const valid = validateToolRequest(req.params.toolName,args);
  if (!valid.ok) return reply.code(400).send({error:valid.error});
  const discovered = runtime.getTools(req.params.id);
  if (!discovered) return reply.code(404).send({error:'MCP connection not found'});
  if (!discovered.some(t=>t.name===req.params.toolName)) return reply.code(404).send({error:'Tool not discovered'});
  const {rows} = await pool.query('SELECT permission,requires_approval FROM mcp_tool_permissions WHERE connection_id=$1 AND tool_name=$2',[req.params.id,req.params.toolName]);
  if (!rows[0]) return reply.code(403).send({error:'Tool denied: no permission configured'});
  const {permission,requires_approval:configuredApproval}=rows[0];
  if (!canRequestTool(req.user.role,permission)) return reply.code(403).send({error:'Insufficient role for this tool permission'});
  if (requiresHumanApproval(permission,configuredApproval)) {
    const created=await pool.query(`INSERT INTO mcp_tool_approvals(connection_id,tool_name,arguments,permission,requested_by)
      VALUES($1,$2,$3::jsonb,$4,$5) RETURNING id,status,created_at`,[req.params.id,req.params.toolName,JSON.stringify(args),permission,req.user.id]);
    await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'mcp.tool.approval_requested','mcp_tool_approval',$2,$3::jsonb)",[req.user.id,created.rows[0].id,JSON.stringify({connectionId:req.params.id,toolName:req.params.toolName,permission})]);
    return reply.code(202).send({approval:created.rows[0],message:'Execution is blocked until an admin approves it'});
  }
  try {
    const result=await runtime.callTool(req.params.id,req.params.toolName,args);
    await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'mcp.tool.executed','mcp_tool',$2,$3::jsonb)",[req.user.id,req.params.toolName,JSON.stringify({connectionId:req.params.id,permission})]);
    return {result};
  } catch (error) {
    req.log.warn({err:error},'MCP tool call failed');
    return reply.code(502).send({error:'MCP tool execution failed'});
  }
});
app.get('/api/v1/mcp/approvals', async (req,reply) => {
  if (!pool) return reply.code(503).send({error:'Database is required'});
  const status=req.query.status || 'pending';
  if (!['pending','approved','rejected','executing','executed','failed'].includes(status)) return reply.code(400).send({error:'Invalid status'});
  const {rows}=await pool.query(`SELECT a.id,a.connection_id,a.tool_name,a.arguments,a.permission,a.status,a.requested_by,u.email AS requester_email,a.created_at,a.reviewed_by,a.reviewed_at,a.review_note
    FROM mcp_tool_approvals a JOIN admin_users u ON u.id=a.requested_by WHERE a.status=$1 ORDER BY a.created_at DESC LIMIT 100`,[status]);
  return {items:rows};
});
app.post('/api/v1/mcp/approvals/:id/review', {schema:{body:{type:'object',additionalProperties:false,required:['decision'],properties:{decision:{type:'string',enum:['approved','rejected']},note:{type:'string',maxLength:1000}}}}}, async(req,reply)=>{
  if(!pool)return reply.code(503).send({error:'Database is required'});
  if(req.user.id=== (await pool.query('SELECT requested_by FROM mcp_tool_approvals WHERE id=$1',[req.params.id])).rows[0]?.requested_by) return reply.code(403).send({error:'Requester cannot review their own tool request'});
  const {rows}=await pool.query(`UPDATE mcp_tool_approvals SET status=$1,reviewed_by=$2,review_note=$3,reviewed_at=now()
    WHERE id=$4 AND status='pending' RETURNING id,status,reviewed_at`,[req.body.decision,req.user.id,req.body.note||null,req.params.id]);
  if(!rows[0])return reply.code(409).send({error:'Approval not found or already reviewed'});
  await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,$2,'mcp_tool_approval',$3,$4::jsonb)",[req.user.id,'mcp.tool.'+req.body.decision,req.params.id,JSON.stringify({note:req.body.note||null})]);
  return rows[0];
});
app.post('/api/v1/mcp/approvals/:id/execute', async(req,reply)=>{
  if(!pool)return reply.code(503).send({error:'Database is required'});
  const claimed=await pool.query(`UPDATE mcp_tool_approvals SET status='executing'
    WHERE id=$1 AND status='approved' AND reviewed_by IS NOT NULL AND EXISTS (SELECT 1 FROM mcp_tool_permissions p WHERE p.connection_id=mcp_tool_approvals.connection_id AND p.tool_name=mcp_tool_approvals.tool_name AND p.permission=mcp_tool_approvals.permission) RETURNING connection_id,tool_name,arguments,permission,requested_by`,[req.params.id]);
  if(!claimed.rows[0])return reply.code(409).send({error:'Only an approved, unexecuted request can run'});
  const job=claimed.rows[0];
  try {
    const result=await runtime.callTool(job.connection_id,job.tool_name,job.arguments);
    const safeResult=JSON.stringify(result ?? null).slice(0,32000);
    await pool.query("UPDATE mcp_tool_approvals SET status='executed',result=$1::jsonb,executed_at=now() WHERE id=$2",[safeResult,req.params.id]);
    await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'mcp.tool.approval_executed','mcp_tool_approval',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({connectionId:job.connection_id,toolName:job.tool_name})]);
    return {id:req.params.id,status:'executed',result};
  } catch(error) {
    await pool.query("UPDATE mcp_tool_approvals SET status='failed',error_code='TOOL_EXECUTION_FAILED',executed_at=now() WHERE id=$1",[req.params.id]);
    req.log.warn({err:error},'Approved MCP tool execution failed');
    return reply.code(502).send({id:req.params.id,status:'failed',error:'Approved tool execution failed'});
  }
});

app.delete('/api/v1/mcp/connections/:id', async (req, reply) => {
  const exists = runtime.listConnections().some(x=>x.id===req.params.id);
  if (!exists) return reply.code(404).send({ error:'MCP connection not found' });
  await runtime.disconnect(req.params.id);
  if (pool) await pool.query('DELETE FROM mcp_connections WHERE id=$1',[req.params.id]);
  return { success:true };
});
app.setNotFoundHandler((req,reply)=>req.url.startsWith('/api/')?reply.code(404).send({error:'Not found'}):reply.code(404).type('text/plain').send('Not found'));
app.addHook('onClose', async()=>{ await runtime.closeAll(); if(pool) await pool.end(); });
try {
  if (pool) { await initDatabase(); const email=process.env.BOOTSTRAP_ADMIN_EMAIL,password=process.env.BOOTSTRAP_ADMIN_PASSWORD; if(email&&password){ const n=Number((await pool.query('SELECT count(*)::int AS n FROM admin_users')).rows[0].n); if(n===0)await pool.query("INSERT INTO admin_users(email,password_hash,role) VALUES(lower($1),$2,'owner')",[email,await hashPassword(password)]); } const saved=(await pool.query("SELECT id,name,transport,endpoint,secret_ref AS \"secretEnv\",enabled,status,created_at AS \"createdAt\" FROM mcp_connections WHERE transport='streamable-http' AND endpoint IS NOT NULL")).rows; for (const row of saved) { try { runtime.register({...row,secretEnv:row.secretEnv,enabled:false,status:'registered'}); } catch {} } }
  await app.listen({ port, host });
} catch (error) { app.log.error(error); process.exit(1); }
},type:{type:'string',enum:['campaign_metric']},
 campaignId:{type:'string',format:'uuid'},metricDate:{type:'string',pattern:'^[0-9]{4}-[0-9]{2}-[0-9]{2}
 const {rows}=await pool.query("SELECT currency,count(DISTINCT campaign_id)::int AS campaigns,coalesce(sum(impressions),0)::text AS impressions,coalesce(sum(clicks),0)::text AS clicks,coalesce(sum(reactions),0)::text AS reactions,coalesce(sum(comments),0)::text AS comments,coalesce(sum(leads),0)::text AS leads,coalesce(sum(conversions),0)::text AS conversions,coalesce(sum(spend),0)::text AS spend,coalesce(sum(revenue),0)::text AS revenue FROM campaign_metrics WHERE metric_date>=CURRENT_DATE-29 GROUP BY currency ORDER BY currency");
 return {periodDays:30,byCurrency:rows.map(row=>({...row,...calculatePerformance(row)}))};
});
app.get('/api/v1/campaigns/:id/metrics',async(req,reply)=>{
 const found=await pool.query('SELECT id FROM campaigns WHERE id=$1',[req.params.id]);
 if(!found.rows[0])return reply.code(404).send({error:'Campaign not found'});
 const {rows}=await pool.query('SELECT id,campaign_id,metric_date,source,impressions,clicks,reactions,comments,leads,conversions,spend,revenue,currency,notes,created_at,updated_at FROM campaign_metrics WHERE campaign_id=$1 ORDER BY metric_date DESC LIMIT 180',[req.params.id]);
 return {items:rows.map(row=>({...row,...calculatePerformance(row)}))};
});

app.post('/api/v1/campaigns/:id/metrics',{schema:{body:{type:'object',additionalProperties:false,required:['metricDate'],properties:{
 metricDate:{type:'string',pattern:'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'},source:{type:'string',enum:['manual','telegram','discord','x','mcp']},
 impressions:{type:'integer',minimum:0,maximum:1000000000},clicks:{type:'integer',minimum:0,maximum:1000000000},
 reactions:{type:'integer',minimum:0,maximum:1000000000},comments:{type:'integer',minimum:0,maximum:1000000000},
 leads:{type:'integer',minimum:0,maximum:1000000000},conversions:{type:'integer',minimum:0,maximum:1000000000},
 spend:{type:'number',minimum:0,maximum:1000000000000},revenue:{type:'number',minimum:0,maximum:1000000000000},
 currency:{type:'string',pattern:'^[A-Z][A-Z][A-Z]$'},notes:{type:'string',maxLength:2000}
}}}},async(req,reply)=>{
 const campaign=(await pool.query('SELECT id,created_by FROM campaigns WHERE id=$1',[req.params.id])).rows[0];
 if(!campaign)return reply.code(404).send({error:'Campaign not found'});
 if(campaign.created_by!==req.user.id&&!['owner','admin'].includes(req.user.role))return reply.code(403).send({error:'Only the campaign creator or an admin can record metrics'});
 const input={...req.body},check=validateMetricInput(input);
 if(!check.valid)return reply.code(400).send({error:'Invalid metric values',field:check.field});
 const values=[req.params.id,input.metricDate,input.source||'manual',input.impressions||0,input.clicks||0,input.reactions||0,input.comments||0,input.leads||0,input.conversions||0,input.spend||0,input.revenue||0,input.currency||'USD',input.notes||null,req.user.id];
 const sql="INSERT INTO campaign_metrics(campaign_id,metric_date,source,impressions,clicks,reactions,comments,leads,conversions,spend,revenue,currency,notes,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT(campaign_id,metric_date,source) DO UPDATE SET impressions=EXCLUDED.impressions,clicks=EXCLUDED.clicks,reactions=EXCLUDED.reactions,comments=EXCLUDED.comments,leads=EXCLUDED.leads,conversions=EXCLUDED.conversions,spend=EXCLUDED.spend,revenue=EXCLUDED.revenue,currency=EXCLUDED.currency,notes=EXCLUDED.notes,updated_at=now() RETURNING id,campaign_id,metric_date,source,impressions,clicks,reactions,comments,leads,conversions,spend,revenue,currency,notes,created_at,updated_at";
 const saved=await pool.query(sql,values);
 await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'campaign.metrics.upserted','campaign_metric',$2,$3::jsonb)",[req.user.id,saved.rows[0].id,JSON.stringify({campaignId:req.params.id,date:input.metricDate,source:input.source||'manual'})]);
 return reply.code(201).send({...saved.rows[0],...calculatePerformance(saved.rows[0])});
});
app.get('/api/v1/campaigns', async (req, reply) => {
  const status = req.query.status;
  const allowed = ['draft','pending_approval','approved','scheduled','published','rejected','failed'];
  if (status && !allowed.includes(status)) return reply.code(400).send({ error: 'Invalid campaign status' });
  const values = [];
  let sql = 'SELECT c.id,c.title,c.objective,c.platform,c.external_channel_id,c.channel,c.status,c.content,c.created_by,c.approved_by,c.approved_at,c.created_at,c.updated_at,u.email AS created_by_email FROM campaigns c LEFT JOIN admin_users u ON u.id=c.created_by';
  if (status) { values.push(status); sql += ' WHERE c.status=$1'; }
  sql += ' ORDER BY c.created_at DESC LIMIT 100';
  const { rows } = await pool.query(sql, values);
  return { items: rows };
});

app.get('/api/v1/campaigns/:id', async (req, reply) => {
  const { rows } = await pool.query('SELECT c.*,u.email AS created_by_email FROM campaigns c LEFT JOIN admin_users u ON u.id=c.created_by WHERE c.id=$1', [req.params.id]);
  if (!rows[0]) return reply.code(404).send({ error: 'Campaign not found' });
  return rows[0];
});

app.post('/api/v1/campaigns', { schema: { body: {
  type: 'object', additionalProperties: false, required: ['title','platform','externalChannelId','content'],
  properties: {
    title: { type: 'string', minLength: 3, maxLength: 160 },
    objective: { type: 'string', maxLength: 1000 },
    platform: { type: 'string', enum: ['telegram','discord','x','reddit','other'] },
    externalChannelId: { type: 'string', minLength: 1, maxLength: 180 },
    content: { type: 'string', minLength: 1, maxLength: 12000 }
  }
}}}, async (req, reply) => {
  const { title, objective, platform, externalChannelId, content } = req.body;
  const { rows } = await pool.query(
    "INSERT INTO campaigns(title,objective,platform,external_channel_id,channel,content,created_by,status) VALUES($1,$2,$3,$4,$4,$5,$6,'draft') RETURNING id,title,objective,platform,external_channel_id,channel,content,status,created_by,created_at",
    [title, objective || null, platform, externalChannelId, content, req.user.id]
  );
  await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'campaign.created','campaign',$2,$3::jsonb)",
    [req.user.id, rows[0].id, JSON.stringify({ platform, externalChannelId })]);
  return reply.code(201).send(rows[0]);
});

app.patch('/api/v1/campaigns/:id', { schema: { body: {
  type: 'object', additionalProperties: false,
  properties: {
    title: { type: 'string', minLength: 3, maxLength: 160 },
    objective: { type: 'string', maxLength: 1000 },
    platform: { type: 'string', enum: ['telegram','discord','x','reddit','other'] },
    externalChannelId: { type: 'string', minLength: 1, maxLength: 180 },
    content: { type: 'string', minLength: 1, maxLength: 12000 }
  }
}}}, async (req, reply) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query('SELECT id,status,created_by FROM campaigns WHERE id=$1 FOR UPDATE', [req.params.id]);
    const campaign = found.rows[0];
    if (!campaign) { await client.query('ROLLBACK'); return reply.code(404).send({ error: 'Campaign not found' }); }
    if (!canEditCampaign(req.user.role, campaign.created_by, req.user.id, campaign.status)) {
      await client.query('ROLLBACK');
      return reply.code(403).send({ error: 'Only the creator or an admin may edit a draft or rejected campaign' });
    }
    const body = req.body;
    const updated = await client.query(
      'UPDATE campaigns SET title=COALESCE($2,title),objective=COALESCE($3,objective),platform=COALESCE($4,platform),external_channel_id=COALESCE($5,external_channel_id),channel=COALESCE($5,channel),content=COALESCE($6,content),updated_at=now() WHERE id=$1 RETURNING id,title,objective,platform,external_channel_id,content,status,updated_at',
      [req.params.id, body.title ?? null, body.objective ?? null, body.platform ?? null, body.externalChannelId ?? null, body.content ?? null]
    );
    await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'campaign.updated','campaign',$2,'{}'::jsonb)", [req.user.id, req.params.id]);
    await client.query('COMMIT');
    return updated.rows[0];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
});

app.post('/api/v1/campaigns/:id/submit', async (req, reply) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      'SELECT c.id,c.status,c.platform,c.external_channel_id,c.created_by,cp.permission_status,cp.verified_at FROM campaigns c LEFT JOIN channel_permissions cp ON cp.platform=c.platform AND cp.external_channel_id=c.external_channel_id WHERE c.id=$1 FOR UPDATE OF c',
      [req.params.id]
    );
    const campaign = found.rows[0];
    if (!campaign) { await client.query('ROLLBACK'); return reply.code(404).send({ error: 'Campaign not found' }); }
    if (campaign.created_by !== req.user.id && !['owner','admin'].includes(req.user.role)) { await client.query('ROLLBACK'); return reply.code(403).send({ error: 'Only the campaign creator or an admin may submit it' }); }
    if (!canSubmitCampaign(campaign.status, campaign.permission_status, campaign.verified_at)) {
      await client.query('ROLLBACK');
      return reply.code(409).send({ error: 'Campaign must be a draft and its channel must be admin-confirmed as authorized before review' });
    }
    const updated = await client.query("UPDATE campaigns SET status='pending_approval',updated_at=now() WHERE id=$1 RETURNING id,status,updated_at", [req.params.id]);
    await client.query("INSERT INTO approval_events(campaign_id,actor_id,action) VALUES($1,$2,'submitted')", [req.params.id, req.user.id]);
    await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'campaign.submitted','campaign',$2,'{}'::jsonb)", [req.user.id, req.params.id]);
    await client.query('COMMIT');
    return updated.rows[0];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
});

app.post('/api/v1/campaigns/:id/review', { schema: { body: {
  type: 'object', additionalProperties: false, required: ['decision'],
  properties: { decision: { type: 'string', enum: ['approved','rejected'] }, note: { type: 'string', maxLength: 1000 } }
}}}, async (req, reply) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query('SELECT id,status,created_by FROM campaigns WHERE id=$1 FOR UPDATE', [req.params.id]);
    const campaign = found.rows[0];
    if (!campaign) { await client.query('ROLLBACK'); return reply.code(404).send({ error: 'Campaign not found' }); }
    if (!canReviewCampaign(req.user.role, campaign.created_by, req.user.id, campaign.status)) {
      await client.query('ROLLBACK');
      return reply.code(409).send({ error: 'Campaign cannot be reviewed by this user in its current state' });
    }
    const nextStatus = req.body.decision;
    const updated = await client.query("UPDATE campaigns SET status=$1,approved_by=$2,approved_at=CASE WHEN $4 THEN now() ELSE NULL END,updated_at=now() WHERE id=$3 RETURNING id,status,approved_by,approved_at,updated_at",
      [nextStatus, req.user.id, req.params.id, nextStatus === 'approved']);
    await client.query('INSERT INTO approval_events(campaign_id,actor_id,action,note) VALUES($1,$2,$3,$4)',
      [req.params.id, req.user.id, nextStatus, req.body.note || null]);
    await client.query('INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,$2,$3,$4,$5::jsonb)',
      [req.user.id, 'campaign.' + nextStatus, 'campaign', req.params.id, JSON.stringify({ note: req.body.note || null })]);
    await client.query('COMMIT');
    return updated.rows[0];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
});

app.get('/api/v1/marketing/channels', async () => {
  const { rows } = await pool.query('SELECT id,platform,external_channel_id,display_name,permission_status,verified_at,verification_method,updated_at FROM channel_permissions ORDER BY platform,display_name');
  return { items: rows };
});

app.post('/api/v1/marketing/channels', { schema: { body: {
  type: 'object', additionalProperties: false, required: ['platform','externalChannelId','displayName','permissionStatus','confirmed'],
  properties: {
    platform: { type: 'string', enum: ['telegram','discord','x','reddit','other'] },
    externalChannelId: { type: 'string', minLength: 1, maxLength: 180 },
    displayName: { type: 'string', minLength: 1, maxLength: 160 },
    permissionStatus: { type: 'string', enum: ['unknown','bot_admin','partner_authorized','not_authorized'] },
    confirmed: { type: 'boolean' }
  }
}}}, async (req, reply) => {
  const authorized = ['bot_admin','partner_authorized'].includes(req.body.permissionStatus);
  if (authorized && req.body.confirmed !== true) return reply.code(400).send({ error: 'Explicit admin confirmation is required for an authorized channel' });
  const verifiedAt = authorized && req.body.confirmed ? new Date().toISOString() : null;
  const method = verifiedAt ? 'admin_attestation' : null;
  const { rows } = await pool.query(
    'INSERT INTO channel_permissions(platform,external_channel_id,display_name,permission_status,verified_at,verification_method) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(platform,external_channel_id) DO UPDATE SET display_name=EXCLUDED.display_name,permission_status=EXCLUDED.permission_status,verified_at=EXCLUDED.verified_at,verification_method=EXCLUDED.verification_method,updated_at=now() RETURNING id,platform,external_channel_id,display_name,permission_status,verified_at,verification_method',
    [req.body.platform, req.body.externalChannelId, req.body.displayName, req.body.permissionStatus, verifiedAt, method]
  );
  await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'marketing.channel.permission_updated','channel',$2,$3::jsonb)",
    [req.user.id, rows[0].id, JSON.stringify({ platform: req.body.platform, permissionStatus: req.body.permissionStatus, verificationMethod: method })]);
  return reply.code(200).send(rows[0]);
});

app.get('/api/v1/mcp/connections', async () => ({ items: runtime.listConnections() }));

app.post('/api/v1/mcp/connections', { schema: { body: {
  type:'object', additionalProperties:false, required:['name','transport','endpoint'],
  properties:{ name:{type:'string',minLength:2,maxLength:80}, transport:{type:'string',enum:['streamable-http']}, endpoint:{type:'string',minLength:8,maxLength:500}, secretEnv:{type:'string',pattern:'^MCP_SECRET_[A-Z0-9_]{1,64}$'} }
}}}, async (req, reply) => {
  const { name, transport, endpoint, secretEnv } = req.body;
  const policy = validateRemoteEndpoint(endpoint, process.env.MCP_ALLOWED_HOSTS || '');
  if (!policy.ok) return reply.code(400).send({ error: policy.error });
  if (secretEnv && (!validateSecretEnvName(secretEnv) || !process.env[secretEnv])) return reply.code(400).send({ error: 'Secret reference must name a configured MCP_SECRET_* environment variable' });
  const id = randomUUID(), createdAt = new Date().toISOString();
  if (pool) {
    await pool.query('INSERT INTO mcp_connections (id,name,transport,endpoint,secret_ref,enabled,status) VALUES ($1,$2,$3,$4,$5,false,$6)', [id,name,transport,endpoint,secretEnv || null,'registered']);
  }
  const item = runtime.register({ id,name,transport,endpoint,secretEnv:secretEnv || null,createdAt,status:'registered',enabled:false });
  return reply.code(201).send(item);
});
app.post('/api/v1/mcp/connections/:id/connect', async (req, reply) => {
  try {
    const result = await runtime.connect(req.params.id);
    if (pool) await pool.query('UPDATE mcp_connections SET status=$1, enabled=true, updated_at=now() WHERE id=$2', ['connected',req.params.id]);
    return result;
  } catch (error) {
    req.log.warn({ err:error }, 'MCP connect failed');
    if (pool) await pool.query('UPDATE mcp_connections SET status=$1, enabled=false, updated_at=now() WHERE id=$2', ['error',req.params.id]).catch(()=>{});
    return reply.code(502).send({ error:'MCP connection failed', detail:'Remote MCP server unavailable or rejected initialization' });
  }
});
app.post('/api/v1/mcp/connections/:id/disconnect', async (req, reply) => {
  const ok = await runtime.disconnect(req.params.id);
  if (!ok) return reply.code(404).send({ error:'MCP connection not found' });
  if (pool) await pool.query('UPDATE mcp_connections SET status=$1, enabled=false, updated_at=now() WHERE id=$2', ['disconnected',req.params.id]);
  return { success:true };
});
app.get('/api/v1/mcp/connections/:id/tools', async (req, reply) => {
  const tools = runtime.getTools(req.params.id);
  if (!tools) return reply.code(404).send({ error:'MCP connection not found' });
  return { items:tools };
});

app.get('/api/v1/mcp/connections/:id/permissions', async (req, reply) => {
  if (!pool) return reply.code(503).send({ error: 'Database is required for tool permissions' });
  const { rows } = await pool.query('SELECT tool_name,permission,requires_approval FROM mcp_tool_permissions WHERE connection_id=$1 ORDER BY tool_name', [req.params.id]);
  return { items: rows };
});
app.put('/api/v1/mcp/connections/:id/permissions/:toolName', { schema: { body: {
  type:'object', additionalProperties:false, required:['permission'],
  properties:{ permission:{type:'string',enum:PERMISSIONS}, requiresApproval:{type:'boolean'} }
}}}, async (req, reply) => {
  if (!pool) return reply.code(503).send({ error: 'Database is required for tool permissions' });
  const known = runtime.getTools(req.params.id);
  if (!known) return reply.code(404).send({ error: 'MCP connection not found' });
  if (!known.some(t => t.name === req.params.toolName)) return reply.code(404).send({ error: 'Tool not discovered on this connection' });
  const permission = req.body.permission;
  const requires = permission === 'publish' || permission === 'admin' ? true : (req.body.requiresApproval ?? true);
  const { rows } = await pool.query(`INSERT INTO mcp_tool_permissions(connection_id,tool_name,permission,requires_approval)
    VALUES($1,$2,$3,$4) ON CONFLICT(connection_id,tool_name) DO UPDATE SET permission=EXCLUDED.permission,requires_approval=EXCLUDED.requires_approval
    RETURNING tool_name,permission,requires_approval`, [req.params.id,req.params.toolName,permission,requires]);
  await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'mcp.permission.updated','mcp_tool',$2,$3::jsonb)", [req.user.id,req.params.toolName,JSON.stringify({connectionId:req.params.id,permission,requiresApproval:requires})]);
  return rows[0];
});
app.post('/api/v1/mcp/connections/:id/tools/:toolName/call', { schema:{ body:{type:'object',additionalProperties:false,properties:{arguments:{type:'object',default:{}}}} } }, async (req, reply) => {
  if (!pool) return reply.code(503).send({error:'Database is required for controlled tool execution'});
  const args = req.body?.arguments ?? {};
  const valid = validateToolRequest(req.params.toolName,args);
  if (!valid.ok) return reply.code(400).send({error:valid.error});
  const discovered = runtime.getTools(req.params.id);
  if (!discovered) return reply.code(404).send({error:'MCP connection not found'});
  if (!discovered.some(t=>t.name===req.params.toolName)) return reply.code(404).send({error:'Tool not discovered'});
  const {rows} = await pool.query('SELECT permission,requires_approval FROM mcp_tool_permissions WHERE connection_id=$1 AND tool_name=$2',[req.params.id,req.params.toolName]);
  if (!rows[0]) return reply.code(403).send({error:'Tool denied: no permission configured'});
  const {permission,requires_approval:configuredApproval}=rows[0];
  if (!canRequestTool(req.user.role,permission)) return reply.code(403).send({error:'Insufficient role for this tool permission'});
  if (requiresHumanApproval(permission,configuredApproval)) {
    const created=await pool.query(`INSERT INTO mcp_tool_approvals(connection_id,tool_name,arguments,permission,requested_by)
      VALUES($1,$2,$3::jsonb,$4,$5) RETURNING id,status,created_at`,[req.params.id,req.params.toolName,JSON.stringify(args),permission,req.user.id]);
    await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'mcp.tool.approval_requested','mcp_tool_approval',$2,$3::jsonb)",[req.user.id,created.rows[0].id,JSON.stringify({connectionId:req.params.id,toolName:req.params.toolName,permission})]);
    return reply.code(202).send({approval:created.rows[0],message:'Execution is blocked until an admin approves it'});
  }
  try {
    const result=await runtime.callTool(req.params.id,req.params.toolName,args);
    await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'mcp.tool.executed','mcp_tool',$2,$3::jsonb)",[req.user.id,req.params.toolName,JSON.stringify({connectionId:req.params.id,permission})]);
    return {result};
  } catch (error) {
    req.log.warn({err:error},'MCP tool call failed');
    return reply.code(502).send({error:'MCP tool execution failed'});
  }
});
app.get('/api/v1/mcp/approvals', async (req,reply) => {
  if (!pool) return reply.code(503).send({error:'Database is required'});
  const status=req.query.status || 'pending';
  if (!['pending','approved','rejected','executing','executed','failed'].includes(status)) return reply.code(400).send({error:'Invalid status'});
  const {rows}=await pool.query(`SELECT a.id,a.connection_id,a.tool_name,a.arguments,a.permission,a.status,a.requested_by,u.email AS requester_email,a.created_at,a.reviewed_by,a.reviewed_at,a.review_note
    FROM mcp_tool_approvals a JOIN admin_users u ON u.id=a.requested_by WHERE a.status=$1 ORDER BY a.created_at DESC LIMIT 100`,[status]);
  return {items:rows};
});
app.post('/api/v1/mcp/approvals/:id/review', {schema:{body:{type:'object',additionalProperties:false,required:['decision'],properties:{decision:{type:'string',enum:['approved','rejected']},note:{type:'string',maxLength:1000}}}}}, async(req,reply)=>{
  if(!pool)return reply.code(503).send({error:'Database is required'});
  if(req.user.id=== (await pool.query('SELECT requested_by FROM mcp_tool_approvals WHERE id=$1',[req.params.id])).rows[0]?.requested_by) return reply.code(403).send({error:'Requester cannot review their own tool request'});
  const {rows}=await pool.query(`UPDATE mcp_tool_approvals SET status=$1,reviewed_by=$2,review_note=$3,reviewed_at=now()
    WHERE id=$4 AND status='pending' RETURNING id,status,reviewed_at`,[req.body.decision,req.user.id,req.body.note||null,req.params.id]);
  if(!rows[0])return reply.code(409).send({error:'Approval not found or already reviewed'});
  await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,$2,'mcp_tool_approval',$3,$4::jsonb)",[req.user.id,'mcp.tool.'+req.body.decision,req.params.id,JSON.stringify({note:req.body.note||null})]);
  return rows[0];
});
app.post('/api/v1/mcp/approvals/:id/execute', async(req,reply)=>{
  if(!pool)return reply.code(503).send({error:'Database is required'});
  const claimed=await pool.query(`UPDATE mcp_tool_approvals SET status='executing'
    WHERE id=$1 AND status='approved' AND reviewed_by IS NOT NULL AND EXISTS (SELECT 1 FROM mcp_tool_permissions p WHERE p.connection_id=mcp_tool_approvals.connection_id AND p.tool_name=mcp_tool_approvals.tool_name AND p.permission=mcp_tool_approvals.permission) RETURNING connection_id,tool_name,arguments,permission,requested_by`,[req.params.id]);
  if(!claimed.rows[0])return reply.code(409).send({error:'Only an approved, unexecuted request can run'});
  const job=claimed.rows[0];
  try {
    const result=await runtime.callTool(job.connection_id,job.tool_name,job.arguments);
    const safeResult=JSON.stringify(result ?? null).slice(0,32000);
    await pool.query("UPDATE mcp_tool_approvals SET status='executed',result=$1::jsonb,executed_at=now() WHERE id=$2",[safeResult,req.params.id]);
    await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'mcp.tool.approval_executed','mcp_tool_approval',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({connectionId:job.connection_id,toolName:job.tool_name})]);
    return {id:req.params.id,status:'executed',result};
  } catch(error) {
    await pool.query("UPDATE mcp_tool_approvals SET status='failed',error_code='TOOL_EXECUTION_FAILED',executed_at=now() WHERE id=$1",[req.params.id]);
    req.log.warn({err:error},'Approved MCP tool execution failed');
    return reply.code(502).send({id:req.params.id,status:'failed',error:'Approved tool execution failed'});
  }
});

app.delete('/api/v1/mcp/connections/:id', async (req, reply) => {
  const exists = runtime.listConnections().some(x=>x.id===req.params.id);
  if (!exists) return reply.code(404).send({ error:'MCP connection not found' });
  await runtime.disconnect(req.params.id);
  if (pool) await pool.query('DELETE FROM mcp_connections WHERE id=$1',[req.params.id]);
  return { success:true };
});
app.setNotFoundHandler((req,reply)=>req.url.startsWith('/api/')?reply.code(404).send({error:'Not found'}):reply.code(404).type('text/plain').send('Not found'));
app.addHook('onClose', async()=>{ await runtime.closeAll(); if(pool) await pool.end(); });
try {
  if (pool) { await initDatabase(); const email=process.env.BOOTSTRAP_ADMIN_EMAIL,password=process.env.BOOTSTRAP_ADMIN_PASSWORD; if(email&&password){ const n=Number((await pool.query('SELECT count(*)::int AS n FROM admin_users')).rows[0].n); if(n===0)await pool.query("INSERT INTO admin_users(email,password_hash,role) VALUES(lower($1),$2,'owner')",[email,await hashPassword(password)]); } const saved=(await pool.query("SELECT id,name,transport,endpoint,secret_ref AS \"secretEnv\",enabled,status,created_at AS \"createdAt\" FROM mcp_connections WHERE transport='streamable-http' AND endpoint IS NOT NULL")).rows; for (const row of saved) { try { runtime.register({...row,secretEnv:row.secretEnv,enabled:false,status:'registered'}); } catch {} } }
  await app.listen({ port, host });
} catch (error) { app.log.error(error); process.exit(1); }
},
 metrics:{type:'object',additionalProperties:false,properties:{
  impressions:{type:'integer',minimum:0,maximum:1000000000},clicks:{type:'integer',minimum:0,maximum:1000000000},
  reactions:{type:'integer',minimum:0,maximum:1000000000},comments:{type:'integer',minimum:0,maximum:1000000000},
  leads:{type:'integer',minimum:0,maximum:1000000000},conversions:{type:'integer',minimum:0,maximum:1000000000},
  spend:{type:'number',minimum:0,maximum:1000000000000},revenue:{type:'number',minimum:0,maximum:1000000000000},
  currency:{type:'string',pattern:'^[A-Z][A-Z][A-Z]
 const {rows}=await pool.query("SELECT currency,count(DISTINCT campaign_id)::int AS campaigns,coalesce(sum(impressions),0)::text AS impressions,coalesce(sum(clicks),0)::text AS clicks,coalesce(sum(reactions),0)::text AS reactions,coalesce(sum(comments),0)::text AS comments,coalesce(sum(leads),0)::text AS leads,coalesce(sum(conversions),0)::text AS conversions,coalesce(sum(spend),0)::text AS spend,coalesce(sum(revenue),0)::text AS revenue FROM campaign_metrics WHERE metric_date>=CURRENT_DATE-29 GROUP BY currency ORDER BY currency");
 return {periodDays:30,byCurrency:rows.map(row=>({...row,...calculatePerformance(row)}))};
});
app.get('/api/v1/campaigns/:id/metrics',async(req,reply)=>{
 const found=await pool.query('SELECT id FROM campaigns WHERE id=$1',[req.params.id]);
 if(!found.rows[0])return reply.code(404).send({error:'Campaign not found'});
 const {rows}=await pool.query('SELECT id,campaign_id,metric_date,source,impressions,clicks,reactions,comments,leads,conversions,spend,revenue,currency,notes,created_at,updated_at FROM campaign_metrics WHERE campaign_id=$1 ORDER BY metric_date DESC LIMIT 180',[req.params.id]);
 return {items:rows.map(row=>({...row,...calculatePerformance(row)}))};
});

app.post('/api/v1/campaigns/:id/metrics',{schema:{body:{type:'object',additionalProperties:false,required:['metricDate'],properties:{
 metricDate:{type:'string',pattern:'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'},source:{type:'string',enum:['manual','telegram','discord','x','mcp']},
 impressions:{type:'integer',minimum:0,maximum:1000000000},clicks:{type:'integer',minimum:0,maximum:1000000000},
 reactions:{type:'integer',minimum:0,maximum:1000000000},comments:{type:'integer',minimum:0,maximum:1000000000},
 leads:{type:'integer',minimum:0,maximum:1000000000},conversions:{type:'integer',minimum:0,maximum:1000000000},
 spend:{type:'number',minimum:0,maximum:1000000000000},revenue:{type:'number',minimum:0,maximum:1000000000000},
 currency:{type:'string',pattern:'^[A-Z][A-Z][A-Z]$'},notes:{type:'string',maxLength:2000}
}}}},async(req,reply)=>{
 const campaign=(await pool.query('SELECT id,created_by FROM campaigns WHERE id=$1',[req.params.id])).rows[0];
 if(!campaign)return reply.code(404).send({error:'Campaign not found'});
 if(campaign.created_by!==req.user.id&&!['owner','admin'].includes(req.user.role))return reply.code(403).send({error:'Only the campaign creator or an admin can record metrics'});
 const input={...req.body},check=validateMetricInput(input);
 if(!check.valid)return reply.code(400).send({error:'Invalid metric values',field:check.field});
 const values=[req.params.id,input.metricDate,input.source||'manual',input.impressions||0,input.clicks||0,input.reactions||0,input.comments||0,input.leads||0,input.conversions||0,input.spend||0,input.revenue||0,input.currency||'USD',input.notes||null,req.user.id];
 const sql="INSERT INTO campaign_metrics(campaign_id,metric_date,source,impressions,clicks,reactions,comments,leads,conversions,spend,revenue,currency,notes,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT(campaign_id,metric_date,source) DO UPDATE SET impressions=EXCLUDED.impressions,clicks=EXCLUDED.clicks,reactions=EXCLUDED.reactions,comments=EXCLUDED.comments,leads=EXCLUDED.leads,conversions=EXCLUDED.conversions,spend=EXCLUDED.spend,revenue=EXCLUDED.revenue,currency=EXCLUDED.currency,notes=EXCLUDED.notes,updated_at=now() RETURNING id,campaign_id,metric_date,source,impressions,clicks,reactions,comments,leads,conversions,spend,revenue,currency,notes,created_at,updated_at";
 const saved=await pool.query(sql,values);
 await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'campaign.metrics.upserted','campaign_metric',$2,$3::jsonb)",[req.user.id,saved.rows[0].id,JSON.stringify({campaignId:req.params.id,date:input.metricDate,source:input.source||'manual'})]);
 return reply.code(201).send({...saved.rows[0],...calculatePerformance(saved.rows[0])});
});
app.get('/api/v1/campaigns', async (req, reply) => {
  const status = req.query.status;
  const allowed = ['draft','pending_approval','approved','scheduled','published','rejected','failed'];
  if (status && !allowed.includes(status)) return reply.code(400).send({ error: 'Invalid campaign status' });
  const values = [];
  let sql = 'SELECT c.id,c.title,c.objective,c.platform,c.external_channel_id,c.channel,c.status,c.content,c.created_by,c.approved_by,c.approved_at,c.created_at,c.updated_at,u.email AS created_by_email FROM campaigns c LEFT JOIN admin_users u ON u.id=c.created_by';
  if (status) { values.push(status); sql += ' WHERE c.status=$1'; }
  sql += ' ORDER BY c.created_at DESC LIMIT 100';
  const { rows } = await pool.query(sql, values);
  return { items: rows };
});

app.get('/api/v1/campaigns/:id', async (req, reply) => {
  const { rows } = await pool.query('SELECT c.*,u.email AS created_by_email FROM campaigns c LEFT JOIN admin_users u ON u.id=c.created_by WHERE c.id=$1', [req.params.id]);
  if (!rows[0]) return reply.code(404).send({ error: 'Campaign not found' });
  return rows[0];
});

app.post('/api/v1/campaigns', { schema: { body: {
  type: 'object', additionalProperties: false, required: ['title','platform','externalChannelId','content'],
  properties: {
    title: { type: 'string', minLength: 3, maxLength: 160 },
    objective: { type: 'string', maxLength: 1000 },
    platform: { type: 'string', enum: ['telegram','discord','x','reddit','other'] },
    externalChannelId: { type: 'string', minLength: 1, maxLength: 180 },
    content: { type: 'string', minLength: 1, maxLength: 12000 }
  }
}}}, async (req, reply) => {
  const { title, objective, platform, externalChannelId, content } = req.body;
  const { rows } = await pool.query(
    "INSERT INTO campaigns(title,objective,platform,external_channel_id,channel,content,created_by,status) VALUES($1,$2,$3,$4,$4,$5,$6,'draft') RETURNING id,title,objective,platform,external_channel_id,channel,content,status,created_by,created_at",
    [title, objective || null, platform, externalChannelId, content, req.user.id]
  );
  await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'campaign.created','campaign',$2,$3::jsonb)",
    [req.user.id, rows[0].id, JSON.stringify({ platform, externalChannelId })]);
  return reply.code(201).send(rows[0]);
});

app.patch('/api/v1/campaigns/:id', { schema: { body: {
  type: 'object', additionalProperties: false,
  properties: {
    title: { type: 'string', minLength: 3, maxLength: 160 },
    objective: { type: 'string', maxLength: 1000 },
    platform: { type: 'string', enum: ['telegram','discord','x','reddit','other'] },
    externalChannelId: { type: 'string', minLength: 1, maxLength: 180 },
    content: { type: 'string', minLength: 1, maxLength: 12000 }
  }
}}}, async (req, reply) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query('SELECT id,status,created_by FROM campaigns WHERE id=$1 FOR UPDATE', [req.params.id]);
    const campaign = found.rows[0];
    if (!campaign) { await client.query('ROLLBACK'); return reply.code(404).send({ error: 'Campaign not found' }); }
    if (!canEditCampaign(req.user.role, campaign.created_by, req.user.id, campaign.status)) {
      await client.query('ROLLBACK');
      return reply.code(403).send({ error: 'Only the creator or an admin may edit a draft or rejected campaign' });
    }
    const body = req.body;
    const updated = await client.query(
      'UPDATE campaigns SET title=COALESCE($2,title),objective=COALESCE($3,objective),platform=COALESCE($4,platform),external_channel_id=COALESCE($5,external_channel_id),channel=COALESCE($5,channel),content=COALESCE($6,content),updated_at=now() WHERE id=$1 RETURNING id,title,objective,platform,external_channel_id,content,status,updated_at',
      [req.params.id, body.title ?? null, body.objective ?? null, body.platform ?? null, body.externalChannelId ?? null, body.content ?? null]
    );
    await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'campaign.updated','campaign',$2,'{}'::jsonb)", [req.user.id, req.params.id]);
    await client.query('COMMIT');
    return updated.rows[0];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
});

app.post('/api/v1/campaigns/:id/submit', async (req, reply) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      'SELECT c.id,c.status,c.platform,c.external_channel_id,c.created_by,cp.permission_status,cp.verified_at FROM campaigns c LEFT JOIN channel_permissions cp ON cp.platform=c.platform AND cp.external_channel_id=c.external_channel_id WHERE c.id=$1 FOR UPDATE OF c',
      [req.params.id]
    );
    const campaign = found.rows[0];
    if (!campaign) { await client.query('ROLLBACK'); return reply.code(404).send({ error: 'Campaign not found' }); }
    if (campaign.created_by !== req.user.id && !['owner','admin'].includes(req.user.role)) { await client.query('ROLLBACK'); return reply.code(403).send({ error: 'Only the campaign creator or an admin may submit it' }); }
    if (!canSubmitCampaign(campaign.status, campaign.permission_status, campaign.verified_at)) {
      await client.query('ROLLBACK');
      return reply.code(409).send({ error: 'Campaign must be a draft and its channel must be admin-confirmed as authorized before review' });
    }
    const updated = await client.query("UPDATE campaigns SET status='pending_approval',updated_at=now() WHERE id=$1 RETURNING id,status,updated_at", [req.params.id]);
    await client.query("INSERT INTO approval_events(campaign_id,actor_id,action) VALUES($1,$2,'submitted')", [req.params.id, req.user.id]);
    await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'campaign.submitted','campaign',$2,'{}'::jsonb)", [req.user.id, req.params.id]);
    await client.query('COMMIT');
    return updated.rows[0];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
});

app.post('/api/v1/campaigns/:id/review', { schema: { body: {
  type: 'object', additionalProperties: false, required: ['decision'],
  properties: { decision: { type: 'string', enum: ['approved','rejected'] }, note: { type: 'string', maxLength: 1000 } }
}}}, async (req, reply) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query('SELECT id,status,created_by FROM campaigns WHERE id=$1 FOR UPDATE', [req.params.id]);
    const campaign = found.rows[0];
    if (!campaign) { await client.query('ROLLBACK'); return reply.code(404).send({ error: 'Campaign not found' }); }
    if (!canReviewCampaign(req.user.role, campaign.created_by, req.user.id, campaign.status)) {
      await client.query('ROLLBACK');
      return reply.code(409).send({ error: 'Campaign cannot be reviewed by this user in its current state' });
    }
    const nextStatus = req.body.decision;
    const updated = await client.query("UPDATE campaigns SET status=$1,approved_by=$2,approved_at=CASE WHEN $4 THEN now() ELSE NULL END,updated_at=now() WHERE id=$3 RETURNING id,status,approved_by,approved_at,updated_at",
      [nextStatus, req.user.id, req.params.id, nextStatus === 'approved']);
    await client.query('INSERT INTO approval_events(campaign_id,actor_id,action,note) VALUES($1,$2,$3,$4)',
      [req.params.id, req.user.id, nextStatus, req.body.note || null]);
    await client.query('INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,$2,$3,$4,$5::jsonb)',
      [req.user.id, 'campaign.' + nextStatus, 'campaign', req.params.id, JSON.stringify({ note: req.body.note || null })]);
    await client.query('COMMIT');
    return updated.rows[0];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
});

app.get('/api/v1/marketing/channels', async () => {
  const { rows } = await pool.query('SELECT id,platform,external_channel_id,display_name,permission_status,verified_at,verification_method,updated_at FROM channel_permissions ORDER BY platform,display_name');
  return { items: rows };
});

app.post('/api/v1/marketing/channels', { schema: { body: {
  type: 'object', additionalProperties: false, required: ['platform','externalChannelId','displayName','permissionStatus','confirmed'],
  properties: {
    platform: { type: 'string', enum: ['telegram','discord','x','reddit','other'] },
    externalChannelId: { type: 'string', minLength: 1, maxLength: 180 },
    displayName: { type: 'string', minLength: 1, maxLength: 160 },
    permissionStatus: { type: 'string', enum: ['unknown','bot_admin','partner_authorized','not_authorized'] },
    confirmed: { type: 'boolean' }
  }
}}}, async (req, reply) => {
  const authorized = ['bot_admin','partner_authorized'].includes(req.body.permissionStatus);
  if (authorized && req.body.confirmed !== true) return reply.code(400).send({ error: 'Explicit admin confirmation is required for an authorized channel' });
  const verifiedAt = authorized && req.body.confirmed ? new Date().toISOString() : null;
  const method = verifiedAt ? 'admin_attestation' : null;
  const { rows } = await pool.query(
    'INSERT INTO channel_permissions(platform,external_channel_id,display_name,permission_status,verified_at,verification_method) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(platform,external_channel_id) DO UPDATE SET display_name=EXCLUDED.display_name,permission_status=EXCLUDED.permission_status,verified_at=EXCLUDED.verified_at,verification_method=EXCLUDED.verification_method,updated_at=now() RETURNING id,platform,external_channel_id,display_name,permission_status,verified_at,verification_method',
    [req.body.platform, req.body.externalChannelId, req.body.displayName, req.body.permissionStatus, verifiedAt, method]
  );
  await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'marketing.channel.permission_updated','channel',$2,$3::jsonb)",
    [req.user.id, rows[0].id, JSON.stringify({ platform: req.body.platform, permissionStatus: req.body.permissionStatus, verificationMethod: method })]);
  return reply.code(200).send(rows[0]);
});

app.get('/api/v1/mcp/connections', async () => ({ items: runtime.listConnections() }));

app.post('/api/v1/mcp/connections', { schema: { body: {
  type:'object', additionalProperties:false, required:['name','transport','endpoint'],
  properties:{ name:{type:'string',minLength:2,maxLength:80}, transport:{type:'string',enum:['streamable-http']}, endpoint:{type:'string',minLength:8,maxLength:500}, secretEnv:{type:'string',pattern:'^MCP_SECRET_[A-Z0-9_]{1,64}$'} }
}}}, async (req, reply) => {
  const { name, transport, endpoint, secretEnv } = req.body;
  const policy = validateRemoteEndpoint(endpoint, process.env.MCP_ALLOWED_HOSTS || '');
  if (!policy.ok) return reply.code(400).send({ error: policy.error });
  if (secretEnv && (!validateSecretEnvName(secretEnv) || !process.env[secretEnv])) return reply.code(400).send({ error: 'Secret reference must name a configured MCP_SECRET_* environment variable' });
  const id = randomUUID(), createdAt = new Date().toISOString();
  if (pool) {
    await pool.query('INSERT INTO mcp_connections (id,name,transport,endpoint,secret_ref,enabled,status) VALUES ($1,$2,$3,$4,$5,false,$6)', [id,name,transport,endpoint,secretEnv || null,'registered']);
  }
  const item = runtime.register({ id,name,transport,endpoint,secretEnv:secretEnv || null,createdAt,status:'registered',enabled:false });
  return reply.code(201).send(item);
});
app.post('/api/v1/mcp/connections/:id/connect', async (req, reply) => {
  try {
    const result = await runtime.connect(req.params.id);
    if (pool) await pool.query('UPDATE mcp_connections SET status=$1, enabled=true, updated_at=now() WHERE id=$2', ['connected',req.params.id]);
    return result;
  } catch (error) {
    req.log.warn({ err:error }, 'MCP connect failed');
    if (pool) await pool.query('UPDATE mcp_connections SET status=$1, enabled=false, updated_at=now() WHERE id=$2', ['error',req.params.id]).catch(()=>{});
    return reply.code(502).send({ error:'MCP connection failed', detail:'Remote MCP server unavailable or rejected initialization' });
  }
});
app.post('/api/v1/mcp/connections/:id/disconnect', async (req, reply) => {
  const ok = await runtime.disconnect(req.params.id);
  if (!ok) return reply.code(404).send({ error:'MCP connection not found' });
  if (pool) await pool.query('UPDATE mcp_connections SET status=$1, enabled=false, updated_at=now() WHERE id=$2', ['disconnected',req.params.id]);
  return { success:true };
});
app.get('/api/v1/mcp/connections/:id/tools', async (req, reply) => {
  const tools = runtime.getTools(req.params.id);
  if (!tools) return reply.code(404).send({ error:'MCP connection not found' });
  return { items:tools };
});

app.get('/api/v1/mcp/connections/:id/permissions', async (req, reply) => {
  if (!pool) return reply.code(503).send({ error: 'Database is required for tool permissions' });
  const { rows } = await pool.query('SELECT tool_name,permission,requires_approval FROM mcp_tool_permissions WHERE connection_id=$1 ORDER BY tool_name', [req.params.id]);
  return { items: rows };
});
app.put('/api/v1/mcp/connections/:id/permissions/:toolName', { schema: { body: {
  type:'object', additionalProperties:false, required:['permission'],
  properties:{ permission:{type:'string',enum:PERMISSIONS}, requiresApproval:{type:'boolean'} }
}}}, async (req, reply) => {
  if (!pool) return reply.code(503).send({ error: 'Database is required for tool permissions' });
  const known = runtime.getTools(req.params.id);
  if (!known) return reply.code(404).send({ error: 'MCP connection not found' });
  if (!known.some(t => t.name === req.params.toolName)) return reply.code(404).send({ error: 'Tool not discovered on this connection' });
  const permission = req.body.permission;
  const requires = permission === 'publish' || permission === 'admin' ? true : (req.body.requiresApproval ?? true);
  const { rows } = await pool.query(`INSERT INTO mcp_tool_permissions(connection_id,tool_name,permission,requires_approval)
    VALUES($1,$2,$3,$4) ON CONFLICT(connection_id,tool_name) DO UPDATE SET permission=EXCLUDED.permission,requires_approval=EXCLUDED.requires_approval
    RETURNING tool_name,permission,requires_approval`, [req.params.id,req.params.toolName,permission,requires]);
  await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'mcp.permission.updated','mcp_tool',$2,$3::jsonb)", [req.user.id,req.params.toolName,JSON.stringify({connectionId:req.params.id,permission,requiresApproval:requires})]);
  return rows[0];
});
app.post('/api/v1/mcp/connections/:id/tools/:toolName/call', { schema:{ body:{type:'object',additionalProperties:false,properties:{arguments:{type:'object',default:{}}}} } }, async (req, reply) => {
  if (!pool) return reply.code(503).send({error:'Database is required for controlled tool execution'});
  const args = req.body?.arguments ?? {};
  const valid = validateToolRequest(req.params.toolName,args);
  if (!valid.ok) return reply.code(400).send({error:valid.error});
  const discovered = runtime.getTools(req.params.id);
  if (!discovered) return reply.code(404).send({error:'MCP connection not found'});
  if (!discovered.some(t=>t.name===req.params.toolName)) return reply.code(404).send({error:'Tool not discovered'});
  const {rows} = await pool.query('SELECT permission,requires_approval FROM mcp_tool_permissions WHERE connection_id=$1 AND tool_name=$2',[req.params.id,req.params.toolName]);
  if (!rows[0]) return reply.code(403).send({error:'Tool denied: no permission configured'});
  const {permission,requires_approval:configuredApproval}=rows[0];
  if (!canRequestTool(req.user.role,permission)) return reply.code(403).send({error:'Insufficient role for this tool permission'});
  if (requiresHumanApproval(permission,configuredApproval)) {
    const created=await pool.query(`INSERT INTO mcp_tool_approvals(connection_id,tool_name,arguments,permission,requested_by)
      VALUES($1,$2,$3::jsonb,$4,$5) RETURNING id,status,created_at`,[req.params.id,req.params.toolName,JSON.stringify(args),permission,req.user.id]);
    await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'mcp.tool.approval_requested','mcp_tool_approval',$2,$3::jsonb)",[req.user.id,created.rows[0].id,JSON.stringify({connectionId:req.params.id,toolName:req.params.toolName,permission})]);
    return reply.code(202).send({approval:created.rows[0],message:'Execution is blocked until an admin approves it'});
  }
  try {
    const result=await runtime.callTool(req.params.id,req.params.toolName,args);
    await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'mcp.tool.executed','mcp_tool',$2,$3::jsonb)",[req.user.id,req.params.toolName,JSON.stringify({connectionId:req.params.id,permission})]);
    return {result};
  } catch (error) {
    req.log.warn({err:error},'MCP tool call failed');
    return reply.code(502).send({error:'MCP tool execution failed'});
  }
});
app.get('/api/v1/mcp/approvals', async (req,reply) => {
  if (!pool) return reply.code(503).send({error:'Database is required'});
  const status=req.query.status || 'pending';
  if (!['pending','approved','rejected','executing','executed','failed'].includes(status)) return reply.code(400).send({error:'Invalid status'});
  const {rows}=await pool.query(`SELECT a.id,a.connection_id,a.tool_name,a.arguments,a.permission,a.status,a.requested_by,u.email AS requester_email,a.created_at,a.reviewed_by,a.reviewed_at,a.review_note
    FROM mcp_tool_approvals a JOIN admin_users u ON u.id=a.requested_by WHERE a.status=$1 ORDER BY a.created_at DESC LIMIT 100`,[status]);
  return {items:rows};
});
app.post('/api/v1/mcp/approvals/:id/review', {schema:{body:{type:'object',additionalProperties:false,required:['decision'],properties:{decision:{type:'string',enum:['approved','rejected']},note:{type:'string',maxLength:1000}}}}}, async(req,reply)=>{
  if(!pool)return reply.code(503).send({error:'Database is required'});
  if(req.user.id=== (await pool.query('SELECT requested_by FROM mcp_tool_approvals WHERE id=$1',[req.params.id])).rows[0]?.requested_by) return reply.code(403).send({error:'Requester cannot review their own tool request'});
  const {rows}=await pool.query(`UPDATE mcp_tool_approvals SET status=$1,reviewed_by=$2,review_note=$3,reviewed_at=now()
    WHERE id=$4 AND status='pending' RETURNING id,status,reviewed_at`,[req.body.decision,req.user.id,req.body.note||null,req.params.id]);
  if(!rows[0])return reply.code(409).send({error:'Approval not found or already reviewed'});
  await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,$2,'mcp_tool_approval',$3,$4::jsonb)",[req.user.id,'mcp.tool.'+req.body.decision,req.params.id,JSON.stringify({note:req.body.note||null})]);
  return rows[0];
});
app.post('/api/v1/mcp/approvals/:id/execute', async(req,reply)=>{
  if(!pool)return reply.code(503).send({error:'Database is required'});
  const claimed=await pool.query(`UPDATE mcp_tool_approvals SET status='executing'
    WHERE id=$1 AND status='approved' AND reviewed_by IS NOT NULL AND EXISTS (SELECT 1 FROM mcp_tool_permissions p WHERE p.connection_id=mcp_tool_approvals.connection_id AND p.tool_name=mcp_tool_approvals.tool_name AND p.permission=mcp_tool_approvals.permission) RETURNING connection_id,tool_name,arguments,permission,requested_by`,[req.params.id]);
  if(!claimed.rows[0])return reply.code(409).send({error:'Only an approved, unexecuted request can run'});
  const job=claimed.rows[0];
  try {
    const result=await runtime.callTool(job.connection_id,job.tool_name,job.arguments);
    const safeResult=JSON.stringify(result ?? null).slice(0,32000);
    await pool.query("UPDATE mcp_tool_approvals SET status='executed',result=$1::jsonb,executed_at=now() WHERE id=$2",[safeResult,req.params.id]);
    await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'mcp.tool.approval_executed','mcp_tool_approval',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({connectionId:job.connection_id,toolName:job.tool_name})]);
    return {id:req.params.id,status:'executed',result};
  } catch(error) {
    await pool.query("UPDATE mcp_tool_approvals SET status='failed',error_code='TOOL_EXECUTION_FAILED',executed_at=now() WHERE id=$1",[req.params.id]);
    req.log.warn({err:error},'Approved MCP tool execution failed');
    return reply.code(502).send({id:req.params.id,status:'failed',error:'Approved tool execution failed'});
  }
});

app.delete('/api/v1/mcp/connections/:id', async (req, reply) => {
  const exists = runtime.listConnections().some(x=>x.id===req.params.id);
  if (!exists) return reply.code(404).send({ error:'MCP connection not found' });
  await runtime.disconnect(req.params.id);
  if (pool) await pool.query('DELETE FROM mcp_connections WHERE id=$1',[req.params.id]);
  return { success:true };
});
app.setNotFoundHandler((req,reply)=>req.url.startsWith('/api/')?reply.code(404).send({error:'Not found'}):reply.code(404).type('text/plain').send('Not found'));
app.addHook('onClose', async()=>{ await runtime.closeAll(); if(pool) await pool.end(); });
try {
  if (pool) { await initDatabase(); const email=process.env.BOOTSTRAP_ADMIN_EMAIL,password=process.env.BOOTSTRAP_ADMIN_PASSWORD; if(email&&password){ const n=Number((await pool.query('SELECT count(*)::int AS n FROM admin_users')).rows[0].n); if(n===0)await pool.query("INSERT INTO admin_users(email,password_hash,role) VALUES(lower($1),$2,'owner')",[email,await hashPassword(password)]); } const saved=(await pool.query("SELECT id,name,transport,endpoint,secret_ref AS \"secretEnv\",enabled,status,created_at AS \"createdAt\" FROM mcp_connections WHERE transport='streamable-http' AND endpoint IS NOT NULL")).rows; for (const row of saved) { try { runtime.register({...row,secretEnv:row.secretEnv,enabled:false,status:'registered'}); } catch {} } }
  await app.listen({ port, host });
} catch (error) { app.log.error(error); process.exit(1); }
},notes:{type:'string',maxLength:2000}
 }}
}}}},async(req,reply)=>{
 if(!pool)return reply.code(503).send({error:'Database is required'});
 const secret=process.env.TELEGRAM_BRIDGE_SECRET;
 if(!secret||secret.length<32)return reply.code(503).send({error:'Telegram bridge is not configured'});
 const timestamp=req.headers['x-ioapimarket-timestamp'],signature=req.headers['x-ioapimarket-signature'];
 if(!verifyBridgeSignature({secret,timestamp,signature,payload:req.body}))return reply.code(401).send({error:'Invalid or expired webhook signature'});
 const valid=validateTelegramBridgeEvent(req.body);
 if(!valid.valid)return reply.code(400).send({error:'Invalid Telegram bridge event',field:valid.field});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const inserted=await client.query("INSERT INTO integration_webhook_events(source,event_id,event_type,payload_hash) VALUES('telegram',$1,$2,$3) ON CONFLICT(source,event_id) DO NOTHING RETURNING id",[req.body.eventId,req.body.type,payloadHash(req.body)]);
  if(!inserted.rows[0]){
   const existing=(await client.query("SELECT payload_hash FROM integration_webhook_events WHERE source='telegram' AND event_id=$1",[req.body.eventId])).rows[0];
   await client.query('COMMIT');
   if(existing?.payload_hash!==payloadHash(req.body))return reply.code(409).send({error:'Event ID was already used with a different payload'});
   return {accepted:true,duplicate:true,eventId:req.body.eventId};
  }
  const campaign=(await client.query('SELECT id,created_by FROM campaigns WHERE id=$1',[req.body.campaignId])).rows[0];
  if(!campaign){await client.query('ROLLBACK');return reply.code(404).send({error:'Campaign not found'});}
  const m=req.body.metrics;
  const values=[campaign.id,req.body.metricDate,m.impressions||0,m.clicks||0,m.reactions||0,m.comments||0,m.leads||0,m.conversions||0,m.spend||0,m.revenue||0,m.currency||'USD',m.notes||null,campaign.created_by];
  await client.query("INSERT INTO campaign_metrics(campaign_id,metric_date,source,impressions,clicks,reactions,comments,leads,conversions,spend,revenue,currency,notes,created_by) VALUES($1,$2,'telegram',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT(campaign_id,metric_date,source) DO UPDATE SET impressions=EXCLUDED.impressions,clicks=EXCLUDED.clicks,reactions=EXCLUDED.reactions,comments=EXCLUDED.comments,leads=EXCLUDED.leads,conversions=EXCLUDED.conversions,spend=EXCLUDED.spend,revenue=EXCLUDED.revenue,currency=EXCLUDED.currency,notes=EXCLUDED.notes,updated_at=now()",values);
  await client.query('UPDATE integration_webhook_events SET processed_at=now() WHERE id=$1',[inserted.rows[0].id]);
  await client.query('COMMIT');
  return {accepted:true,duplicate:false,eventId:req.body.eventId};
 }catch(error){await client.query('ROLLBACK').catch(()=>{});req.log.error({err:error},'Telegram bridge event failed');return reply.code(500).send({error:'Webhook processing failed'});}
 finally{client.release();}
});

app.get('/api/v1/analytics/summary',async()=>{
 const {rows}=await pool.query("SELECT currency,count(DISTINCT campaign_id)::int AS campaigns,coalesce(sum(impressions),0)::text AS impressions,coalesce(sum(clicks),0)::text AS clicks,coalesce(sum(reactions),0)::text AS reactions,coalesce(sum(comments),0)::text AS comments,coalesce(sum(leads),0)::text AS leads,coalesce(sum(conversions),0)::text AS conversions,coalesce(sum(spend),0)::text AS spend,coalesce(sum(revenue),0)::text AS revenue FROM campaign_metrics WHERE metric_date>=CURRENT_DATE-29 GROUP BY currency ORDER BY currency");
 return {periodDays:30,byCurrency:rows.map(row=>({...row,...calculatePerformance(row)}))};
});
app.get('/api/v1/campaigns/:id/metrics',async(req,reply)=>{
 const found=await pool.query('SELECT id FROM campaigns WHERE id=$1',[req.params.id]);
 if(!found.rows[0])return reply.code(404).send({error:'Campaign not found'});
 const {rows}=await pool.query('SELECT id,campaign_id,metric_date,source,impressions,clicks,reactions,comments,leads,conversions,spend,revenue,currency,notes,created_at,updated_at FROM campaign_metrics WHERE campaign_id=$1 ORDER BY metric_date DESC LIMIT 180',[req.params.id]);
 return {items:rows.map(row=>({...row,...calculatePerformance(row)}))};
});

app.post('/api/v1/campaigns/:id/metrics',{schema:{body:{type:'object',additionalProperties:false,required:['metricDate'],properties:{
 metricDate:{type:'string',pattern:'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'},source:{type:'string',enum:['manual','telegram','discord','x','mcp']},
 impressions:{type:'integer',minimum:0,maximum:1000000000},clicks:{type:'integer',minimum:0,maximum:1000000000},
 reactions:{type:'integer',minimum:0,maximum:1000000000},comments:{type:'integer',minimum:0,maximum:1000000000},
 leads:{type:'integer',minimum:0,maximum:1000000000},conversions:{type:'integer',minimum:0,maximum:1000000000},
 spend:{type:'number',minimum:0,maximum:1000000000000},revenue:{type:'number',minimum:0,maximum:1000000000000},
 currency:{type:'string',pattern:'^[A-Z][A-Z][A-Z]$'},notes:{type:'string',maxLength:2000}
}}}},async(req,reply)=>{
 const campaign=(await pool.query('SELECT id,created_by FROM campaigns WHERE id=$1',[req.params.id])).rows[0];
 if(!campaign)return reply.code(404).send({error:'Campaign not found'});
 if(campaign.created_by!==req.user.id&&!['owner','admin'].includes(req.user.role))return reply.code(403).send({error:'Only the campaign creator or an admin can record metrics'});
 const input={...req.body},check=validateMetricInput(input);
 if(!check.valid)return reply.code(400).send({error:'Invalid metric values',field:check.field});
 const values=[req.params.id,input.metricDate,input.source||'manual',input.impressions||0,input.clicks||0,input.reactions||0,input.comments||0,input.leads||0,input.conversions||0,input.spend||0,input.revenue||0,input.currency||'USD',input.notes||null,req.user.id];
 const sql="INSERT INTO campaign_metrics(campaign_id,metric_date,source,impressions,clicks,reactions,comments,leads,conversions,spend,revenue,currency,notes,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT(campaign_id,metric_date,source) DO UPDATE SET impressions=EXCLUDED.impressions,clicks=EXCLUDED.clicks,reactions=EXCLUDED.reactions,comments=EXCLUDED.comments,leads=EXCLUDED.leads,conversions=EXCLUDED.conversions,spend=EXCLUDED.spend,revenue=EXCLUDED.revenue,currency=EXCLUDED.currency,notes=EXCLUDED.notes,updated_at=now() RETURNING id,campaign_id,metric_date,source,impressions,clicks,reactions,comments,leads,conversions,spend,revenue,currency,notes,created_at,updated_at";
 const saved=await pool.query(sql,values);
 await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'campaign.metrics.upserted','campaign_metric',$2,$3::jsonb)",[req.user.id,saved.rows[0].id,JSON.stringify({campaignId:req.params.id,date:input.metricDate,source:input.source||'manual'})]);
 return reply.code(201).send({...saved.rows[0],...calculatePerformance(saved.rows[0])});
});
app.get('/api/v1/campaigns', async (req, reply) => {
  const status = req.query.status;
  const allowed = ['draft','pending_approval','approved','scheduled','published','rejected','failed'];
  if (status && !allowed.includes(status)) return reply.code(400).send({ error: 'Invalid campaign status' });
  const values = [];
  let sql = 'SELECT c.id,c.title,c.objective,c.platform,c.external_channel_id,c.channel,c.status,c.content,c.created_by,c.approved_by,c.approved_at,c.created_at,c.updated_at,u.email AS created_by_email FROM campaigns c LEFT JOIN admin_users u ON u.id=c.created_by';
  if (status) { values.push(status); sql += ' WHERE c.status=$1'; }
  sql += ' ORDER BY c.created_at DESC LIMIT 100';
  const { rows } = await pool.query(sql, values);
  return { items: rows };
});

app.get('/api/v1/campaigns/:id', async (req, reply) => {
  const { rows } = await pool.query('SELECT c.*,u.email AS created_by_email FROM campaigns c LEFT JOIN admin_users u ON u.id=c.created_by WHERE c.id=$1', [req.params.id]);
  if (!rows[0]) return reply.code(404).send({ error: 'Campaign not found' });
  return rows[0];
});

app.post('/api/v1/campaigns', { schema: { body: {
  type: 'object', additionalProperties: false, required: ['title','platform','externalChannelId','content'],
  properties: {
    title: { type: 'string', minLength: 3, maxLength: 160 },
    objective: { type: 'string', maxLength: 1000 },
    platform: { type: 'string', enum: ['telegram','discord','x','reddit','other'] },
    externalChannelId: { type: 'string', minLength: 1, maxLength: 180 },
    content: { type: 'string', minLength: 1, maxLength: 12000 }
  }
}}}, async (req, reply) => {
  const { title, objective, platform, externalChannelId, content } = req.body;
  const { rows } = await pool.query(
    "INSERT INTO campaigns(title,objective,platform,external_channel_id,channel,content,created_by,status) VALUES($1,$2,$3,$4,$4,$5,$6,'draft') RETURNING id,title,objective,platform,external_channel_id,channel,content,status,created_by,created_at",
    [title, objective || null, platform, externalChannelId, content, req.user.id]
  );
  await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'campaign.created','campaign',$2,$3::jsonb)",
    [req.user.id, rows[0].id, JSON.stringify({ platform, externalChannelId })]);
  return reply.code(201).send(rows[0]);
});

app.patch('/api/v1/campaigns/:id', { schema: { body: {
  type: 'object', additionalProperties: false,
  properties: {
    title: { type: 'string', minLength: 3, maxLength: 160 },
    objective: { type: 'string', maxLength: 1000 },
    platform: { type: 'string', enum: ['telegram','discord','x','reddit','other'] },
    externalChannelId: { type: 'string', minLength: 1, maxLength: 180 },
    content: { type: 'string', minLength: 1, maxLength: 12000 }
  }
}}}, async (req, reply) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query('SELECT id,status,created_by FROM campaigns WHERE id=$1 FOR UPDATE', [req.params.id]);
    const campaign = found.rows[0];
    if (!campaign) { await client.query('ROLLBACK'); return reply.code(404).send({ error: 'Campaign not found' }); }
    if (!canEditCampaign(req.user.role, campaign.created_by, req.user.id, campaign.status)) {
      await client.query('ROLLBACK');
      return reply.code(403).send({ error: 'Only the creator or an admin may edit a draft or rejected campaign' });
    }
    const body = req.body;
    const updated = await client.query(
      'UPDATE campaigns SET title=COALESCE($2,title),objective=COALESCE($3,objective),platform=COALESCE($4,platform),external_channel_id=COALESCE($5,external_channel_id),channel=COALESCE($5,channel),content=COALESCE($6,content),updated_at=now() WHERE id=$1 RETURNING id,title,objective,platform,external_channel_id,content,status,updated_at',
      [req.params.id, body.title ?? null, body.objective ?? null, body.platform ?? null, body.externalChannelId ?? null, body.content ?? null]
    );
    await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'campaign.updated','campaign',$2,'{}'::jsonb)", [req.user.id, req.params.id]);
    await client.query('COMMIT');
    return updated.rows[0];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
});

app.post('/api/v1/campaigns/:id/submit', async (req, reply) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      'SELECT c.id,c.status,c.platform,c.external_channel_id,c.created_by,cp.permission_status,cp.verified_at FROM campaigns c LEFT JOIN channel_permissions cp ON cp.platform=c.platform AND cp.external_channel_id=c.external_channel_id WHERE c.id=$1 FOR UPDATE OF c',
      [req.params.id]
    );
    const campaign = found.rows[0];
    if (!campaign) { await client.query('ROLLBACK'); return reply.code(404).send({ error: 'Campaign not found' }); }
    if (campaign.created_by !== req.user.id && !['owner','admin'].includes(req.user.role)) { await client.query('ROLLBACK'); return reply.code(403).send({ error: 'Only the campaign creator or an admin may submit it' }); }
    if (!canSubmitCampaign(campaign.status, campaign.permission_status, campaign.verified_at)) {
      await client.query('ROLLBACK');
      return reply.code(409).send({ error: 'Campaign must be a draft and its channel must be admin-confirmed as authorized before review' });
    }
    const updated = await client.query("UPDATE campaigns SET status='pending_approval',updated_at=now() WHERE id=$1 RETURNING id,status,updated_at", [req.params.id]);
    await client.query("INSERT INTO approval_events(campaign_id,actor_id,action) VALUES($1,$2,'submitted')", [req.params.id, req.user.id]);
    await client.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'campaign.submitted','campaign',$2,'{}'::jsonb)", [req.user.id, req.params.id]);
    await client.query('COMMIT');
    return updated.rows[0];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
});

app.post('/api/v1/campaigns/:id/review', { schema: { body: {
  type: 'object', additionalProperties: false, required: ['decision'],
  properties: { decision: { type: 'string', enum: ['approved','rejected'] }, note: { type: 'string', maxLength: 1000 } }
}}}, async (req, reply) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query('SELECT id,status,created_by FROM campaigns WHERE id=$1 FOR UPDATE', [req.params.id]);
    const campaign = found.rows[0];
    if (!campaign) { await client.query('ROLLBACK'); return reply.code(404).send({ error: 'Campaign not found' }); }
    if (!canReviewCampaign(req.user.role, campaign.created_by, req.user.id, campaign.status)) {
      await client.query('ROLLBACK');
      return reply.code(409).send({ error: 'Campaign cannot be reviewed by this user in its current state' });
    }
    const nextStatus = req.body.decision;
    const updated = await client.query("UPDATE campaigns SET status=$1,approved_by=$2,approved_at=CASE WHEN $4 THEN now() ELSE NULL END,updated_at=now() WHERE id=$3 RETURNING id,status,approved_by,approved_at,updated_at",
      [nextStatus, req.user.id, req.params.id, nextStatus === 'approved']);
    await client.query('INSERT INTO approval_events(campaign_id,actor_id,action,note) VALUES($1,$2,$3,$4)',
      [req.params.id, req.user.id, nextStatus, req.body.note || null]);
    await client.query('INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,$2,$3,$4,$5::jsonb)',
      [req.user.id, 'campaign.' + nextStatus, 'campaign', req.params.id, JSON.stringify({ note: req.body.note || null })]);
    await client.query('COMMIT');
    return updated.rows[0];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
});

app.get('/api/v1/marketing/channels', async () => {
  const { rows } = await pool.query('SELECT id,platform,external_channel_id,display_name,permission_status,verified_at,verification_method,updated_at FROM channel_permissions ORDER BY platform,display_name');
  return { items: rows };
});

app.post('/api/v1/marketing/channels', { schema: { body: {
  type: 'object', additionalProperties: false, required: ['platform','externalChannelId','displayName','permissionStatus','confirmed'],
  properties: {
    platform: { type: 'string', enum: ['telegram','discord','x','reddit','other'] },
    externalChannelId: { type: 'string', minLength: 1, maxLength: 180 },
    displayName: { type: 'string', minLength: 1, maxLength: 160 },
    permissionStatus: { type: 'string', enum: ['unknown','bot_admin','partner_authorized','not_authorized'] },
    confirmed: { type: 'boolean' }
  }
}}}, async (req, reply) => {
  const authorized = ['bot_admin','partner_authorized'].includes(req.body.permissionStatus);
  if (authorized && req.body.confirmed !== true) return reply.code(400).send({ error: 'Explicit admin confirmation is required for an authorized channel' });
  const verifiedAt = authorized && req.body.confirmed ? new Date().toISOString() : null;
  const method = verifiedAt ? 'admin_attestation' : null;
  const { rows } = await pool.query(
    'INSERT INTO channel_permissions(platform,external_channel_id,display_name,permission_status,verified_at,verification_method) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(platform,external_channel_id) DO UPDATE SET display_name=EXCLUDED.display_name,permission_status=EXCLUDED.permission_status,verified_at=EXCLUDED.verified_at,verification_method=EXCLUDED.verification_method,updated_at=now() RETURNING id,platform,external_channel_id,display_name,permission_status,verified_at,verification_method',
    [req.body.platform, req.body.externalChannelId, req.body.displayName, req.body.permissionStatus, verifiedAt, method]
  );
  await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'marketing.channel.permission_updated','channel',$2,$3::jsonb)",
    [req.user.id, rows[0].id, JSON.stringify({ platform: req.body.platform, permissionStatus: req.body.permissionStatus, verificationMethod: method })]);
  return reply.code(200).send(rows[0]);
});

app.get('/api/v1/mcp/connections', async () => ({ items: runtime.listConnections() }));

app.post('/api/v1/mcp/connections', { schema: { body: {
  type:'object', additionalProperties:false, required:['name','transport','endpoint'],
  properties:{ name:{type:'string',minLength:2,maxLength:80}, transport:{type:'string',enum:['streamable-http']}, endpoint:{type:'string',minLength:8,maxLength:500}, secretEnv:{type:'string',pattern:'^MCP_SECRET_[A-Z0-9_]{1,64}$'} }
}}}, async (req, reply) => {
  const { name, transport, endpoint, secretEnv } = req.body;
  const policy = validateRemoteEndpoint(endpoint, process.env.MCP_ALLOWED_HOSTS || '');
  if (!policy.ok) return reply.code(400).send({ error: policy.error });
  if (secretEnv && (!validateSecretEnvName(secretEnv) || !process.env[secretEnv])) return reply.code(400).send({ error: 'Secret reference must name a configured MCP_SECRET_* environment variable' });
  const id = randomUUID(), createdAt = new Date().toISOString();
  if (pool) {
    await pool.query('INSERT INTO mcp_connections (id,name,transport,endpoint,secret_ref,enabled,status) VALUES ($1,$2,$3,$4,$5,false,$6)', [id,name,transport,endpoint,secretEnv || null,'registered']);
  }
  const item = runtime.register({ id,name,transport,endpoint,secretEnv:secretEnv || null,createdAt,status:'registered',enabled:false });
  return reply.code(201).send(item);
});
app.post('/api/v1/mcp/connections/:id/connect', async (req, reply) => {
  try {
    const result = await runtime.connect(req.params.id);
    if (pool) await pool.query('UPDATE mcp_connections SET status=$1, enabled=true, updated_at=now() WHERE id=$2', ['connected',req.params.id]);
    return result;
  } catch (error) {
    req.log.warn({ err:error }, 'MCP connect failed');
    if (pool) await pool.query('UPDATE mcp_connections SET status=$1, enabled=false, updated_at=now() WHERE id=$2', ['error',req.params.id]).catch(()=>{});
    return reply.code(502).send({ error:'MCP connection failed', detail:'Remote MCP server unavailable or rejected initialization' });
  }
});
app.post('/api/v1/mcp/connections/:id/disconnect', async (req, reply) => {
  const ok = await runtime.disconnect(req.params.id);
  if (!ok) return reply.code(404).send({ error:'MCP connection not found' });
  if (pool) await pool.query('UPDATE mcp_connections SET status=$1, enabled=false, updated_at=now() WHERE id=$2', ['disconnected',req.params.id]);
  return { success:true };
});
app.get('/api/v1/mcp/connections/:id/tools', async (req, reply) => {
  const tools = runtime.getTools(req.params.id);
  if (!tools) return reply.code(404).send({ error:'MCP connection not found' });
  return { items:tools };
});

app.get('/api/v1/mcp/connections/:id/permissions', async (req, reply) => {
  if (!pool) return reply.code(503).send({ error: 'Database is required for tool permissions' });
  const { rows } = await pool.query('SELECT tool_name,permission,requires_approval FROM mcp_tool_permissions WHERE connection_id=$1 ORDER BY tool_name', [req.params.id]);
  return { items: rows };
});
app.put('/api/v1/mcp/connections/:id/permissions/:toolName', { schema: { body: {
  type:'object', additionalProperties:false, required:['permission'],
  properties:{ permission:{type:'string',enum:PERMISSIONS}, requiresApproval:{type:'boolean'} }
}}}, async (req, reply) => {
  if (!pool) return reply.code(503).send({ error: 'Database is required for tool permissions' });
  const known = runtime.getTools(req.params.id);
  if (!known) return reply.code(404).send({ error: 'MCP connection not found' });
  if (!known.some(t => t.name === req.params.toolName)) return reply.code(404).send({ error: 'Tool not discovered on this connection' });
  const permission = req.body.permission;
  const requires = permission === 'publish' || permission === 'admin' ? true : (req.body.requiresApproval ?? true);
  const { rows } = await pool.query(`INSERT INTO mcp_tool_permissions(connection_id,tool_name,permission,requires_approval)
    VALUES($1,$2,$3,$4) ON CONFLICT(connection_id,tool_name) DO UPDATE SET permission=EXCLUDED.permission,requires_approval=EXCLUDED.requires_approval
    RETURNING tool_name,permission,requires_approval`, [req.params.id,req.params.toolName,permission,requires]);
  await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'mcp.permission.updated','mcp_tool',$2,$3::jsonb)", [req.user.id,req.params.toolName,JSON.stringify({connectionId:req.params.id,permission,requiresApproval:requires})]);
  return rows[0];
});
app.post('/api/v1/mcp/connections/:id/tools/:toolName/call', { schema:{ body:{type:'object',additionalProperties:false,properties:{arguments:{type:'object',default:{}}}} } }, async (req, reply) => {
  if (!pool) return reply.code(503).send({error:'Database is required for controlled tool execution'});
  const args = req.body?.arguments ?? {};
  const valid = validateToolRequest(req.params.toolName,args);
  if (!valid.ok) return reply.code(400).send({error:valid.error});
  const discovered = runtime.getTools(req.params.id);
  if (!discovered) return reply.code(404).send({error:'MCP connection not found'});
  if (!discovered.some(t=>t.name===req.params.toolName)) return reply.code(404).send({error:'Tool not discovered'});
  const {rows} = await pool.query('SELECT permission,requires_approval FROM mcp_tool_permissions WHERE connection_id=$1 AND tool_name=$2',[req.params.id,req.params.toolName]);
  if (!rows[0]) return reply.code(403).send({error:'Tool denied: no permission configured'});
  const {permission,requires_approval:configuredApproval}=rows[0];
  if (!canRequestTool(req.user.role,permission)) return reply.code(403).send({error:'Insufficient role for this tool permission'});
  if (requiresHumanApproval(permission,configuredApproval)) {
    const created=await pool.query(`INSERT INTO mcp_tool_approvals(connection_id,tool_name,arguments,permission,requested_by)
      VALUES($1,$2,$3::jsonb,$4,$5) RETURNING id,status,created_at`,[req.params.id,req.params.toolName,JSON.stringify(args),permission,req.user.id]);
    await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'mcp.tool.approval_requested','mcp_tool_approval',$2,$3::jsonb)",[req.user.id,created.rows[0].id,JSON.stringify({connectionId:req.params.id,toolName:req.params.toolName,permission})]);
    return reply.code(202).send({approval:created.rows[0],message:'Execution is blocked until an admin approves it'});
  }
  try {
    const result=await runtime.callTool(req.params.id,req.params.toolName,args);
    await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'mcp.tool.executed','mcp_tool',$2,$3::jsonb)",[req.user.id,req.params.toolName,JSON.stringify({connectionId:req.params.id,permission})]);
    return {result};
  } catch (error) {
    req.log.warn({err:error},'MCP tool call failed');
    return reply.code(502).send({error:'MCP tool execution failed'});
  }
});
app.get('/api/v1/mcp/approvals', async (req,reply) => {
  if (!pool) return reply.code(503).send({error:'Database is required'});
  const status=req.query.status || 'pending';
  if (!['pending','approved','rejected','executing','executed','failed'].includes(status)) return reply.code(400).send({error:'Invalid status'});
  const {rows}=await pool.query(`SELECT a.id,a.connection_id,a.tool_name,a.arguments,a.permission,a.status,a.requested_by,u.email AS requester_email,a.created_at,a.reviewed_by,a.reviewed_at,a.review_note
    FROM mcp_tool_approvals a JOIN admin_users u ON u.id=a.requested_by WHERE a.status=$1 ORDER BY a.created_at DESC LIMIT 100`,[status]);
  return {items:rows};
});
app.post('/api/v1/mcp/approvals/:id/review', {schema:{body:{type:'object',additionalProperties:false,required:['decision'],properties:{decision:{type:'string',enum:['approved','rejected']},note:{type:'string',maxLength:1000}}}}}, async(req,reply)=>{
  if(!pool)return reply.code(503).send({error:'Database is required'});
  if(req.user.id=== (await pool.query('SELECT requested_by FROM mcp_tool_approvals WHERE id=$1',[req.params.id])).rows[0]?.requested_by) return reply.code(403).send({error:'Requester cannot review their own tool request'});
  const {rows}=await pool.query(`UPDATE mcp_tool_approvals SET status=$1,reviewed_by=$2,review_note=$3,reviewed_at=now()
    WHERE id=$4 AND status='pending' RETURNING id,status,reviewed_at`,[req.body.decision,req.user.id,req.body.note||null,req.params.id]);
  if(!rows[0])return reply.code(409).send({error:'Approval not found or already reviewed'});
  await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,$2,'mcp_tool_approval',$3,$4::jsonb)",[req.user.id,'mcp.tool.'+req.body.decision,req.params.id,JSON.stringify({note:req.body.note||null})]);
  return rows[0];
});
app.post('/api/v1/mcp/approvals/:id/execute', async(req,reply)=>{
  if(!pool)return reply.code(503).send({error:'Database is required'});
  const claimed=await pool.query(`UPDATE mcp_tool_approvals SET status='executing'
    WHERE id=$1 AND status='approved' AND reviewed_by IS NOT NULL AND EXISTS (SELECT 1 FROM mcp_tool_permissions p WHERE p.connection_id=mcp_tool_approvals.connection_id AND p.tool_name=mcp_tool_approvals.tool_name AND p.permission=mcp_tool_approvals.permission) RETURNING connection_id,tool_name,arguments,permission,requested_by`,[req.params.id]);
  if(!claimed.rows[0])return reply.code(409).send({error:'Only an approved, unexecuted request can run'});
  const job=claimed.rows[0];
  try {
    const result=await runtime.callTool(job.connection_id,job.tool_name,job.arguments);
    const safeResult=JSON.stringify(result ?? null).slice(0,32000);
    await pool.query("UPDATE mcp_tool_approvals SET status='executed',result=$1::jsonb,executed_at=now() WHERE id=$2",[safeResult,req.params.id]);
    await pool.query("INSERT INTO audit_events(actor_id,action,resource_type,resource_id,metadata) VALUES($1,'mcp.tool.approval_executed','mcp_tool_approval',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({connectionId:job.connection_id,toolName:job.tool_name})]);
    return {id:req.params.id,status:'executed',result};
  } catch(error) {
    await pool.query("UPDATE mcp_tool_approvals SET status='failed',error_code='TOOL_EXECUTION_FAILED',executed_at=now() WHERE id=$1",[req.params.id]);
    req.log.warn({err:error},'Approved MCP tool execution failed');
    return reply.code(502).send({id:req.params.id,status:'failed',error:'Approved tool execution failed'});
  }
});

app.delete('/api/v1/mcp/connections/:id', async (req, reply) => {
  const exists = runtime.listConnections().some(x=>x.id===req.params.id);
  if (!exists) return reply.code(404).send({ error:'MCP connection not found' });
  await runtime.disconnect(req.params.id);
  if (pool) await pool.query('DELETE FROM mcp_connections WHERE id=$1',[req.params.id]);
  return { success:true };
});
app.setNotFoundHandler((req,reply)=>req.url.startsWith('/api/')?reply.code(404).send({error:'Not found'}):reply.code(404).type('text/plain').send('Not found'));
app.addHook('onClose', async()=>{ await runtime.closeAll(); if(pool) await pool.end(); });
try {
  if (pool) { await initDatabase(); const email=process.env.BOOTSTRAP_ADMIN_EMAIL,password=process.env.BOOTSTRAP_ADMIN_PASSWORD; if(email&&password){ const n=Number((await pool.query('SELECT count(*)::int AS n FROM admin_users')).rows[0].n); if(n===0)await pool.query("INSERT INTO admin_users(email,password_hash,role) VALUES(lower($1),$2,'owner')",[email,await hashPassword(password)]); } const saved=(await pool.query("SELECT id,name,transport,endpoint,secret_ref AS \"secretEnv\",enabled,status,created_at AS \"createdAt\" FROM mcp_connections WHERE transport='streamable-http' AND endpoint IS NOT NULL")).rows; for (const row of saved) { try { runtime.register({...row,secretEnv:row.secretEnv,enabled:false,status:'registered'}); } catch {} } }
  await app.listen({ port, host });
} catch (error) { app.log.error(error); process.exit(1); }
