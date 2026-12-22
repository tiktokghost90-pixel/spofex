# Cloudflare D1 Setup Guide for RobRun Cheats Store

## Step 1: Create D1 Database

```bash
# Create the database
wrangler d1 create spofex
```

Copy the `database_id` from the output and update `wrangler.toml`:

```toml
[[d1_databases]]
binding = "DB"
database_name = "spofex"
database_id = "YOUR_ACTUAL_DATABASE_ID_HERE"
```

## Step 2: Run Schema Locally

```bash
# Run schema locally
wrangler d1 execute spofex --local --file=./schema.sql
```

## Step 3: Run Schema Remotely

```bash
# Run schema on production
wrangler d1 execute spofex --remote --file=./schema.sql
```

## Step 4: Add Products and Plans

You can add products and plans via the admin panel or directly via SQL:

```bash
# Add a product
wrangler d1 execute spofex --remote --command="INSERT INTO products (id, name, description, image_url) VALUES ('spoofer', 'Spoofer', 'Premium spoofer software', '')"

# Add a plan
wrangler d1 execute spofex --remote --command="INSERT INTO plans (product_id, label, duration_value, duration_unit, price_cents) VALUES ('spoofer', '1 Week', 1, 'weeks', 500)"
```

## Step 5: Add Codes (Stock)

```bash
# Add codes to a plan (replace PLAN_ID with actual plan ID)
wrangler d1 execute spofex --remote --command="INSERT INTO codes (product_id, plan_id, code) VALUES ('spoofer', 1, 'YOUR-CODE-HERE')"
```

## Step 6: Deploy

```bash
# Deploy to Cloudflare Pages
wrangler pages deploy dist
```

## API Endpoints

- `GET /api/products` - List all products with plans and stock
- `GET /api/products?product=spoofer` - Get specific product
- `POST /api/orders` - Create a new order
- `GET /api/orders/:id` - Check order status
- `POST /api/orders/:id` - Update order status (mark as paid)
- `GET /api/settings` - Get all settings
- `POST /api/settings` - Update settings

## Security Notes

- All prices are read from the database, never from the browser
- Payment verification must be done server-side before marking orders as paid
- Codes are only assigned after payment is confirmed
- Transaction IDs are checked for duplicates
- All queries use prepared statements

## Environment Variables

Set these in Cloudflare Pages dashboard:
- `DB` - D1 database binding (already in wrangler.toml)
- `PROOFS` - R2 bucket binding (already in wrangler.toml)
