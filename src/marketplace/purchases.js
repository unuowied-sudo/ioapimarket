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
