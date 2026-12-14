export function normalizeExternalReference(value,{minLength=3,maxLength=200}={}) {
 if(typeof value!=='string')throw new Error('External reference must be text');
 const compatible=value.normalize('NFKC').trim();
 if(/[\\u0000-\\u001f\\u007f]/.test(compatible))throw new Error('Invalid external reference');
 const normalized=compatible.replace(/\\s+/gu,'').toUpperCase();
 if(normalized.length<minLength||normalized.length>maxLength)throw new Error('Invalid external reference');
 return normalized;
}
