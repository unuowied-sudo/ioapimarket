const norm=v=>String(v||'').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'');
export function scoreCommunityFit({topics=[],audienceSize=0,engagementRate=null,language='',targetLanguages=['en','id','english','indonesian'],region='',targetRegions=[]}){
 const list=Array.isArray(topics)?topics:String(topics).split(','),terms=['crypto','cryptocurrency','blockchain','trading','forex','bitcoin','ethereum','api','developer','fintech','quant'];
 const matches=list.map(x=>norm(x.trim())).filter(x=>x&&terms.some(t=>x.includes(t))),topicScore=Math.min(40,matches.length*10),audience=Number(audienceSize)||0;
 const audienceScore=audience>=1000&&audience<=250000?20:audience>250000&&audience<=1000000?15:audience>0?8:0,engagement=engagementRate===null||engagementRate===''?null:Number(engagementRate);
 const engagementScore=engagement===null||!Number.isFinite(engagement)?5:engagement>=3&&engagement<=15?20:engagement>0&&engagement<3?12:engagement>15?10:0;
 const languageScore=targetLanguages.map(norm).includes(norm(language))?10:0,regionScore=!targetRegions.length||targetRegions.map(norm).includes(norm(region))?10:0;
 const score=Math.min(100,topicScore+audienceScore+engagementScore+languageScore+regionScore);
 return{score,tier:score>=75?'high':score>=50?'medium':'low',factors:{topicScore,audienceScore,engagementScore,languageScore,regionScore},matchedTopics:[...new Set(matches)]};
}
export function validateResearchUrl(value){try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password;}catch{return false;}}