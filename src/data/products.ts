import autoImages from 'virtual:product-images'

export type Plan = {
  label: string
  price: number
}

export type FeatureGroup = {
  name: string
  items: string[]
}

export type Requirement = {
  label: string
  value: string
}

export type FaqItem = {
  q: string
  a: string
}

export type Product = {
  id: string
  name: string
  bio: string
  sold: number
  stock: number
  images: string[]
  plans: Plan[]
  features: FeatureGroup[]
  requirements: Requirement[]
  faq: FaqItem[]
}

type ProductInput = Omit<Product, 'images' | 'bio' | 'features' | 'requirements' | 'faq'> & {
  bio?: string
  images?: string[]
  features?: FeatureGroup[]
  requirements?: Requirement[]
  faq?: FaqItem[]
}

const SHARED_REQUIREMENTS: Requirement[] = [
  { label: 'Architecture', value: '64 bit' },
  { label: 'OS', value: 'Windows' },
  { label: 'Game', value: 'Rob Run' },
  { label: 'Servers', value: 'VAT supported' },
]

const SHARED_FAQ: FaqItem[] = [
  {
    q: 'Where do I download the launcher?',
    a: 'After we confirm payment on Discord I send the launcher and your key in the same chat. Nothing is hosted for public download.',
  },
  {
    q: 'How do I buy?',
    a: 'Open a product, pick a plan, then message me on Discord. Payment is arranged privately. Do not send money until I confirm.',
  },
  {
    q: 'Does it work on VAT servers?',
    a: 'Yes. Both products are set up for VAT servers and update automatically.',
  },
]

function photos(product: ProductInput): string[] {
  if (product.images && product.images.length > 0) {
    return product.images.map((src) =>
      src.startsWith('/') ? src : `/products/${product.id}/${src}`,
    )
  }

  return autoImages[product.id] ?? []
}

/*
  ADD A PRODUCT
  -------------
  1. Copy one of the blocks in PRODUCTS below.
  2. Change id, name, bio, prices, stock, features.
  3. Put photos in:  public/products/<id>/
     Example for id "spoofer":  public/products/spoofer/1.jpg

  ADD IMAGES
  ----------
  Drop .jpg / .png / .webp files in that product folder.
  Name them 1.jpg, 2.jpg, ... if you want a specific order.
  Refresh the page. No code change needed.

  ADD / EDIT BIO
  --------------
  Edit the bio: "..." line on the product. Leave it "" if you have none yet.
*/

const PRODUCTS_INPUT: ProductInput[] = [
  {
    id: 'spoofer',
    name: 'Spoofer',
    bio: 'Hardware ban removal for Rob Run. One button, auto updates, VAT servers.',
    sold: 12,
    stock: 6,
    plans: [
      { label: '14 Days', price: 7 },
      { label: '28 Days', price: 11 },
      { label: 'Lifetime', price: 16 },
    ],
    features: [
      {
        name: 'Spoof',
        items: [
          'Hardware ban removal',
          'One-click start',
          'Works on VAT servers',
          'Clean serials after spoof',
        ],
      },
      {
        name: 'Status',
        items: ['Undetected', 'Auto updates', 'Private build', 'Support on Discord'],
      },
    ],
  },
  {
    id: 'sheet-rental',
    name: 'RobRUN Cheat',
    bio: 'ESP, aimbot, loot tools, and cop join — one button, auto updates, VAT servers.',
    sold: 8,
    stock: 4,
    plans: [
      { label: '7 Days', price: 6 },
      { label: '14 Days', price: 10 },
      { label: '28 Days', price: 15 },
      { label: 'Lifetime', price: 20 },
    ],
    features: [
      {
        name: 'Combat',
        items: ['Aimbot', 'Smooth aim', 'Target players', 'Hold / toggle'],
      },
      {
        name: 'Visuals',
        items: ['Player ESP', 'Loot ESP', 'Keys ESP', 'Distance read'],
      },
      {
        name: 'World',
        items: ['Fast loot', 'Auto join cop', 'One-click start', 'VAT servers'],
      },
      {
        name: 'Status',
        items: ['Undetected', 'Auto updates', 'Private build', 'Support on Discord'],
      },
    ],
  },
]

export const PRODUCTS: Product[] = PRODUCTS_INPUT.map((product) => ({
  ...product,
  bio: (product.bio ?? '').trim(),
  images: photos(product),
  features: product.features ?? [],
  requirements: product.requirements ?? SHARED_REQUIREMENTS,
  faq: product.faq ?? SHARED_FAQ,
}))

export function productById(id: string) {
  return PRODUCTS.find((product) => product.id === id) ?? null
}

export function featureCount(product: Product) {
  return product.features.reduce((sum, group) => sum + group.items.length, 0)
}
