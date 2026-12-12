export function calculateRevenueSplit(totalMinor,basisPoints=1500) {
 const total=BigInt(totalMinor);
 if(total<0n||!Number.isInteger(basisPoints)||basisPoints<0||basisPoints>5000)throw new Error('Invalid amount or platform commission');
 const platformFee=total*BigInt(basisPoints)/10000n;
 return {totalMinor:total.toString(),platformFeeMinor:platformFee.toString(),developerEarningMinor:(total-platformFee).toString()};
}
export function subscriptionExpiry(startedAt,billingInterval) {
 const start=new Date(startedAt);
 if(Number.isNaN(start.getTime())||!['month','year'].includes(billingInterval))throw new Error('Invalid subscription interval');
 const end=new Date(start),day=start.getUTCDate();
 if(billingInterval==='month'){
  const targetMonth=end.getUTCMonth()+1;
  end.setUTCDate(1);end.setUTCMonth(targetMonth);
  const lastDay=new Date(Date.UTC(end.getUTCFullYear(),end.getUTCMonth()+1,0)).getUTCDate();
  end.setUTCDate(Math.min(day,lastDay));
 }else{
  const targetYear=end.getUTCFullYear()+1,month=end.getUTCMonth();
  end.setUTCDate(1);end.setUTCFullYear(targetYear);
  const lastDay=new Date(Date.UTC(targetYear,month+1,0)).getUTCDate();
  end.setUTCDate(Math.min(day,lastDay));
 }
 return end;
}

/**
 * Decide whether a metered Skill call is allowed and how much it costs.
 * Values are integer minor currency units; no floating-point arithmetic is used.
 */
export function decideUsageCharge({callsUsed,includedCalls,maxCalls,chargeModel,perCallPriceMinor,overageEnabled,overagePriceMinor}) {
 const used=BigInt(callsUsed??0),included=BigInt(includedCalls??0);
 const cap=maxCalls===null||maxCalls===undefined?null:BigInt(maxCalls);
 const perCall=BigInt(perCallPriceMinor??0),overage=BigInt(overagePriceMinor??0);
 if(used<0n||included<0n||(cap!==null&&cap<0n)||perCall<0n||overage<0n)throw new Error('Usage counters and prices must be non-negative');
 if(!['per_skill','per_call'].includes(chargeModel))throw new Error('Unsupported Skill charge model');
 if(cap!==null&&cap<included)throw new Error('Maximum calls cannot be lower than included calls');
 if(cap!==null&&used>=cap)return {allowed:false,chargeMinor:'0',reason:'maximum_calls_reached'};
 if(used<included)return {allowed:true,chargeMinor:'0',reason:'included_usage'};
 if(chargeModel==='per_call'){
  if(perCall<=0n)throw new Error('Per-call price must be positive');
  return {allowed:true,chargeMinor:perCall.toString(),reason:'per_call'};
 }
 if(!overageEnabled)return {allowed:false,chargeMinor:'0',reason:'included_calls_exhausted'};
 if(overage<=0n)throw new Error('Over-limit price must be positive');
 return {allowed:true,chargeMinor:overage.toString(),reason:'overage'};
}
