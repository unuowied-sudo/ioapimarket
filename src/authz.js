const privileged=['owner','admin'];
export function roleAccessDenial({role,method='GET',path='',canReadRegistry=false}){
 if(path.startsWith('/api/v1/publisher/')&&role!=='seller')return 'Seller role required';
 if(role==='seller'&&!path.startsWith('/api/v1/publisher/'))return 'Seller accounts may only access seller portal resources';
 if(role==='viewer'&&!['GET','HEAD'].includes(method))return 'Insufficient role';
 if(path.startsWith('/api/v1/mcp/')&&!path.includes('/tools/')&&!path.includes('/approvals')&&!(method==='GET'&&canReadRegistry)&&!privileged.includes(role))return 'Admin role required for MCP management';
 if(path.includes('/approvals')&&!privileged.includes(role))return 'Admin role required to review approvals';
 if(path.startsWith('/api/v1/campaigns/')&&path.endsWith('/review')&&!privileged.includes(role))return 'Admin role required to review campaigns';
 if(path.startsWith('/api/v1/marketing/channels')&&method!=='GET'&&!privileged.includes(role))return 'Admin role required to manage channel authorization';
 return null;
}
