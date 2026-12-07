import autoImages from 'virtual:product-images'

export type Plan = {
  label: string
  price: number
}

export type Product = {
  id: string
  name: string
  bio: string
  sold: number
  stock: number
  images: string[]
  plans: Plan[]
}

type ProductInput = Omit<Product, 'images' | 'bio'> & {
  bio?: string
  images?: string[]
}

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
  2. Change id, name, bio, prices, stock.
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
    bio: '',
    sold: 12,
    stock: 6,
    plans: [
      { label: '14 Days', price: 7 },
      { label: '28 Days', price: 11 },
      { label: 'Lifetime', price: 16 },
    ],
  },
  {
    id: 'sheet-rental',
    name: 'Sheet (Rental)',
    bio: '',
    sold: 8,
    stock: 4,
    plans: [
      { label: '7 Days', price: 6 },
      { label: '14 Days', price: 10 },
      { label: '28 Days', price: 15 },
      { label: 'Lifetime', price: 20 },
    ],
  },
]

export const PRODUCTS: Product[] = PRODUCTS_INPUT.map((product) => ({
  ...product,
  bio: (product.bio ?? '').trim(),
  images: photos(product),
}))
