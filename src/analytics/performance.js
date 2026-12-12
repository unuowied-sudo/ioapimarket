const count = v => Number.isSafeInteger(v) && v >= 0;
const amount = v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1_000_000_000_000;
export function validateMetricInput(input) {
  const fields=['impressions','clicks','reactions','comments','leads','conversions'];
  for(const field of fields) if(input[field]!==undefined && !count(input[field])) return {valid:false,field};
  for(const field of ['spend','revenue']) if(input[field]!==undefined && !amount(input[field])) return {valid:false,field};
  if(input.impressions>0 && input.clicks>input.impressions) return {valid:false,field:'clicks'};
  if(input.clicks>0 && input.conversions>input.clicks) return {valid:false,field:'conversions'};
  if(input.currency!==undefined && !/^[A-Z]{3}$/.test(input.currency)) return {valid:false,field:'currency'};
  return {valid:true};
}
export function calculatePerformance(metrics) {
 const impressions=Number(metrics.impressions)||0,clicks=Number(metrics.clicks)||0,leads=Number(metrics.leads)||0,conversions=Number(metrics.conversions)||0,spend=Number(metrics.spend)||0,revenue=Number(metrics.revenue)||0;
 return {ctr:impressions>0?Number((clicks/impressions*100).toFixed(2)):null,conversionRate:clicks>0?Number((conversions/clicks*100).toFixed(2)):null,leadRate:clicks>0?Number((leads/clicks*100).toFixed(2)):null,roi:spend>0?Number(((revenue-spend)/spend*100).toFixed(2)):null,netRevenue:Number((revenue-spend).toFixed(2))};
}