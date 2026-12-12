const HTTPS_URL = /^https:\/\//i;
const SECRET_REF = /^[A-Z][A-Z0-9_]{2,127}$/;

export function reviewApiListing(input = {}, verifiedReviewerEvidence = {}) {
  const findings = [];
  const checklist = {
    identity: Boolean(input.developerName && input.technicalEmail),
    endpoint: Boolean(HTTPS_URL.test(input.baseUrl || '') && HTTPS_URL.test(input.healthCheckUrl || '')),
    schema: Boolean(input.openapi && typeof input.openapi === 'object' && (input.openapi.openapi || input.openapi.swagger)),
    manifest: typeof input.skillManifest === 'string' && input.skillManifest.trim().length >= 20,
    upstreamAuth: typeof input.upstreamAuthRef === 'string' && SECRET_REF.test(input.upstreamAuthRef),
    limits: Number.isInteger(input.rateLimitPerMinute) && input.rateLimitPerMinute > 0 &&
      Number.isInteger(input.timeoutMs) && input.timeoutMs >= 1000 && input.timeoutMs <= 120000,
    pricing: ['freemium', 'subscription', 'pay_as_you_go'].includes(input.pricingModel),
    sandbox: Boolean(input.sampleInput && input.expectedOutput),
    privacy: Boolean(input.privacyDeclaration && typeof input.privacyDeclaration === 'object' &&
      typeof input.privacyDeclaration.storesSensitiveData === 'boolean' &&
      typeof input.privacyDeclaration.usesThirdParties === 'boolean' &&
      typeof input.privacyDeclaration.prohibitedUseAttested === 'boolean')
  };

  for (const [key, passed] of Object.entries(checklist)) {
    if (!passed) findings.push({ code: key.toUpperCase(), severity: 'blocker', message: `Required evidence missing or invalid: ${key}` });
  }

  // Static validation is not a live security test. SSRF, DNS rebinding, TLS, auth and runtime
  // behavior must be verified in an isolated network-controlled review environment.
  const manualEvidence = ['ssrfEgressTest', 'tlsVerification', 'upstreamAuthTest', 'healthCheckObserved'];
  const outstanding = manualEvidence.filter(key => verifiedReviewerEvidence[key] !== true);
  for (const key of outstanding) findings.push({
    code: `MANUAL_${key.toUpperCase()}`,
    severity: 'manual',
    message: `Reviewer must attach verified evidence for ${key}`
  });

  const blockers = findings.some(item => item.severity === 'blocker');
  const decision = blockers ? 'fail' : outstanding.length ? 'conditional' : 'pass';
  return { decision, checklist, findings };
}
