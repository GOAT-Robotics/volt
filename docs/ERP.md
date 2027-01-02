# GOAT ERP

The ERP reads released drawings with their bill of materials, and sends back stock, orders and cost of the parts. Volt keeps the drawings and their versions; the ERP keeps items, purchasing and production. Nothing else in Volt changes, and without a key the connection is off.

## Connect

`scripts/connect-apps.sh` in the ERP folder makes a key and writes it into both `.env` files (`VOLT_ERP_KEY` here). Restart both. The key opens `/api/erp` only. Requests from a browser are refused.

## What the ERP reads

- **Released versions** of the main line and of every customer variant: label, summary, who released it and when. Versions that were replaced stay readable, because products may still use them. Drafts and versions in review are never shared.
- **The bill of materials** of a version, as Volt itself counts it (`src/core/bom.ts`), with the agreed part number from *Parts*. Cables of one type are one line in metres. Cables without a length are named, so that somebody enters it.
- Projects marked **Restricted** are left out. `VOLT_ERP_RESTRICTED=1` includes them.

Every line has a key made of its part number, or of its name and rating when it has none. The ERP remembers which item belongs to a key, so a part is matched once and not for every version. Give parts a part number: a line without one has to be matched by hand, and a new name makes it a new line.

## Product codes

The product codes (MR01, MR02 …) are kept in the ERP and sent here. **New project** offers them: the code becomes the project number, and the released drawing goes to the product with this code by itself. A project that exists already gets the code as its number. Projects without a product code work as before and are linked by hand in the ERP.

## What Volt shows

**ERP stock** lists the parts of drawings that products in the ERP use: item code, free stock, what is on order and when it arrives, what open orders need, and cost. It is visible to everybody who sees *Parts*, and only when the connection is on. The audit log of a project says which product uses a version.
