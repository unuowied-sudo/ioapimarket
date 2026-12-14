export function normalizeExternalReference(value,{minLength=3,maxLength=200}={}) {
 if(typeof value!=='string')throw new Error('External reference must be text');
 const normalized=value.normalize('NFKC').trim().replace(/\\s+/gu,'').toUpperCase();
 if(normalized.length<minLength||normalized.length>maxLength||/[\\u0000-\\u001f\\u007f]/.test(normalized))throw new Error('Invalid external reference');
 return normalized;
}
