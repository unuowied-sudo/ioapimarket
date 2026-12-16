# Payoneer Integration Preparation

Status: architecture prepared; integration is NOT enabled. No Payoneer credentials, API permissions, or sandbox account have been supplied or verified.

## White Label Registration with Tokens V4

The official V4 endpoint for onboarding a payout recipient is:
`POST /v4/programs/{program_id}/payees/register-payee-with-token`.

IO API Market sends an opaque internal `payee_id`, the Payoneer-supported `payee` identity object, and `payout_method` (for example `BANKTRANSFER`, account type, country, and currency). The request uses a program OAuth2 bearer token. Payoneer returns a registration token for the recipient's browser handoff to Payoneer's registration page. Existing Payoneer account holders follow the account-linking route supported by the program.

Implementation in `src/integrations/payoneer.js`:
- Builds a V4 request with opaque IDs and validated bank-transfer country/currency shape.
- Calls only the fixed Payoneer sandbox/production API origin; no caller-controlled host.
- Requires explicit program access and feature gates; production additionally requires production approval.
- Uses a caller-supplied OAuth bearer token, never persists or logs it.
- Returns only the registration token; do not log it or expose it to other users.
- Does not mark a payee active. Payoneer approval/status notification or status query and internal KYC checks remain required before payout eligibility.

The public guide does not define this integration's OAuth token acquisition, precise redirect URL composition, webhook authentication, country/currency eligibility, or production entitlement. Obtain these from Payoneer for the approved program before wiring browser redirects or enabling live payout. The token call is not a payout and does not prove settlement.

## Safety and go-live gates

- Separate Buyer collections (Accounts Receivable/Checkout), Seller/Owner disbursement (Mass Payout/White Label), and Owner withdrawal (Withdrawal); these are different Payoneer products.
- Keep all rails disabled until the relevant product is approved, sandbox tests pass, callback authentication and reconciliation are implemented, and production credentials are separately approved.
- Never credit a wallet from registration tokens, receiving-account details, browser redirects, or a successful API HTTP response alone.
- Preserve maker-checker payout review, stable unique payout references, idempotency, and ledger reconciliation.

Official references:
- White Label Registration with Tokens V4: https://developer.payoneer.com/docs/white-label-registration-with-tokens-v4.html
- Register Payee with Token: https://www.payoneer.com/developers-docs/white-label/white-label-register-payee-with-token/
- Payee onboarding and approval status: https://www.payoneer.com/developers-docs/mass-payout/mass-payee-onboarding/
