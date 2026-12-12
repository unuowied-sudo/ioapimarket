export function calculateRevenueSplit(totalMinor,basisPoints=1500) {
 const total=BigInt(totalMinor);
 if(total<0n||!Number.isInteger(basisPoints)||basisPoints<0||basisPoints>5000)throw new Error('Invalid amount or platform commission');
 const platformFee=total*BigInt(basisPoints)/10000n;
 return {totalMinor:total.toString(),platformFeeMinor:platformFee.toString(),developerEarningMinor:(total-platformFee).toString()};
}
export function subscriptionExpiry(startedAt,billingInterval) {
 const start=new Date(startedAt);
 if(Number.isNaN(start.getTime())||!['month','year'].includes(billingInterval))throw new Error('Invalid subscription interval');
 const end=new Date(start);
 if(billingInterval==='month')end.setUTCMonth(end.getUTCMonth()+1);
 else end.setUTCFullYear(end.getUTCFullYear()+1);
 return end;
}
