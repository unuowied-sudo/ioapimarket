# Unified API Catalog Import

## Sources

- APIs.guru OpenAPI Directory: `https://api.apis.guru/v2/list.json`
- OpenAPI Catalog full index: `https://openapicatalog.com/llms-full.txt`
- Owner-submitted direct OpenAPI JSON URLs from exact HTTPS hostnames enabled in `MARKETPLACE_CATALOG_ALLOWED_HOSTS`.

The two public directories synchronize automatically at application startup when their last successful import is older than seven days. Owner can also trigger an immediate refresh from the Owner console.

## Import boundaries

Catalog synchronization imports discovery metadata and stable specification URLs. It does not create Seller accounts, impersonate API providers, invent API credentials, activate paid access, or publish a listing.

OpenAPI 3.x and Swagger 2.x JSON definitions can be fetched on demand after a verified Seller submits evidence that they own or are authorized to distribute the API and an Owner/Admin approves the claim. Protobuf records are retained as unsupported discovery entries until a compatible runtime is implemented. YAML, GraphQL, AsyncAPI, Postman collections and other formats require a format-specific adapter or conversion to supported OpenAPI JSON before runtime import.

The API gateway only executes approved listings after the Seller provides a valid upstream base URL, health endpoint, secret reference, privacy declaration, pricing plans and the listing passes independent SSRF, TLS, upstream-authentication and health-check review. Imported API specifications are untrusted input and never become active endpoints automatically.

Individual API definitions may have terms and licenses different from the directory's metadata license. Missing license or distribution rights must be reviewed before a catalog entry is claimed, listed, or monetized. Directory inclusion is not a grant of API access, credential rights, or resale rights.

## Marketplace economics

Platform commission is fixed at 15% (1,500 basis points) on successful monetized API purchases and metered API usage. Seller earnings are 85%. Free plans and free/included calls do not create commission revenue. Refunds reverse the corresponding ledger allocation using the existing refund workflow.

All purchases, entitlements, usage metering, wallet charges, payment rails, clearing accounts, ledger, refunds, reviews, analytics, and Seller payouts continue to use the existing marketplace systems. Catalog discovery never writes financial ledger entries.

## Resale and repackaging rights

A Seller may resell or repackage a catalog API only within the rights they hold. When claiming an entry the Seller declares, themselves:

- how they hold the rights: API owner, licensed, or written reseller agreement;
- a public HTTPS link to the written license or permission (required unless they are the owner);
- that the license allows commercial resale (claims without it are refused);
- whether modification or repackaging is allowed, whether attribution is required and the exact attribution text, and when the rights expire;
- acceptance of the [Seller resale terms](../public/seller-terms.html) (version `seller-resale-v1`).

Owner/Admin sees the declared scope next to the ownership and license evidence and cannot approve a claim without declared resale permission. On import, the scope is copied to the listing (`api_listings.resale_rights`). If modification is not allowed, the modernization record gets a `license_no_modification` item that must be reviewed before the listing can be approved. Required attribution is shown to buyers on the listing. When the declared rights expire, the listing leaves the storefront, cannot be purchased and stops serving calls.
