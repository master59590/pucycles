"use client";

import Image from "next/image";
import Link from "next/link";
import { ArrowRight, Minus, Plus, ShoppingBag, Trash2 } from "lucide-react";
import { CustomerShell } from "@/components/customer-shell";
import { useShop } from "@/components/shop-provider";
import { formatMoney } from "@/data/commerce";
import type { CustomerUser } from "@/lib/auth/customer";

const cartCopy = {
  en: {
    kicker: "YOUR SELECTION",
    title: "Shopping cart",
    productSingular: "product",
    productPlural: "products",
    unavailableSingle: "1 saved item is no longer available and will not be included at checkout.",
    unavailablePlural: (count: number) => `${count} saved items are no longer available and will not be included at checkout.`,
    loading: "Loading cart...",
    emptyTitle: "Your cart is empty",
    emptyText: "Find parts matched to your Triumph model.",
    browse: "Browse products",
    decrease: "Decrease quantity",
    increase: "Increase quantity",
    remove: "Remove",
    summary: "Order summary",
    subtotal: "Subtotal",
    shipping: "Shipping",
    thaiShipping: "Thailand",
    internationalQuote: "Quoted at checkout (THB)",
    total: "Estimated total",
    confirmedLater: "Confirmed after quote",
    internationalNote: "International orders: place your order first and the store will confirm Thailand Post shipping in THB before payment. All payments are in THB.",
    thaiNote: (fee: string) => `Thailand shipping is ${fee}. International orders are quoted in THB by the store after checkout.`,
    checkout: "Continue to checkout",
    continueShopping: "Continue shopping",
  },
  th: {
    kicker: "สินค้าที่คุณเลือก",
    title: "ตะกร้าสินค้า",
    productSingular: "รายการ",
    productPlural: "รายการ",
    unavailableSingle: "สินค้า 1 รายการที่บันทึกไว้ไม่พร้อมจำหน่ายแล้ว และจะไม่ถูกรวมในขั้นตอนสั่งซื้อ",
    unavailablePlural: (count: number) => `สินค้า ${count} รายการที่บันทึกไว้ไม่พร้อมจำหน่ายแล้ว และจะไม่ถูกรวมในขั้นตอนสั่งซื้อ`,
    loading: "กำลังโหลดตะกร้า...",
    emptyTitle: "ไม่มีสินค้าในตะกร้า",
    emptyText: "เลือกดูอะไหล่ที่ตรงกับรุ่นรถ Triumph ของคุณ",
    browse: "เลือกดูสินค้า",
    decrease: "ลดจำนวน",
    increase: "เพิ่มจำนวน",
    remove: "ลบ",
    summary: "สรุปคำสั่งซื้อ",
    subtotal: "ค่าสินค้า",
    shipping: "ค่าจัดส่ง",
    thaiShipping: "ในประเทศไทย",
    internationalQuote: "รอร้านแจ้งค่าส่ง (THB)",
    total: "ยอดรวมเบื้องต้น",
    confirmedLater: "สรุปยอดหลังแจ้งค่าส่ง",
    internationalNote: "ลูกค้าต่างประเทศ: กดสั่งซื้อก่อน จากนั้นร้านจะคำนวณค่าส่งไปรษณีย์ไทยเป็นเงินบาท (THB) และแจ้งยอดรวมก่อนชำระเงิน",
    thaiNote: (fee: string) => `ค่าจัดส่งในประเทศไทย ${fee} · ลูกค้าต่างประเทศรอร้านแจ้งค่าส่งเป็น THB หลังสั่งซื้อ`,
    checkout: "ดำเนินการสั่งซื้อ",
    continueShopping: "เลือกดูสินค้าต่อ",
  },
} as const;

export function CartPage({ user, isAdmin, thaiShippingFeeThb }: { user: CustomerUser | null; isAdmin: boolean; thaiShippingFeeThb: number }) {
  const { cart, preferences, updateCart, removeFromCart, hydrated, shopError, products } = useShop();
  const lines = cart.flatMap((line) => { const product = products.find((item) => item.id === line.productId); return product ? [{ ...line, product }] : []; });
  const unavailableItems = cart.length - lines.length;
  const subtotal = lines.reduce((sum, line) => sum + line.product.priceThb * line.quantity, 0);
  const shipping = preferences.countryCode === "TH" ? thaiShippingFeeThb : null;
  const t = cartCopy[preferences.locale];

  return <CustomerShell user={user} isAdmin={isAdmin}><main className="shop-page"><div className="shop-page-heading"><span className="section-kicker">{t.kicker}</span><h1>{t.title}</h1><p>{lines.length} {lines.length === 1 ? t.productSingular : t.productPlural}</p></div>{shopError && <p className="field-error" role="alert">{shopError}</p>}{unavailableItems > 0 && <p className="cart-warning" role="alert">{unavailableItems === 1 ? t.unavailableSingle : t.unavailablePlural(unavailableItems)}</p>}
    {!hydrated ? <div className="shop-loading">{t.loading}</div> : lines.length === 0 ? <div className="shop-empty"><ShoppingBag /><h2>{t.emptyTitle}</h2><p>{t.emptyText}</p><Link className="shop-primary-button" href="/products">{t.browse}</Link></div> : <div className="cart-layout"><section className="cart-lines">{lines.map(({ product, quantity }) => <article key={product.id}><div className="cart-thumb">{product.imageUrls?.[0] ? <Image src={product.imageUrls[0]} alt={product.name} fill sizes="88px" /> : <ShoppingBag />}</div><div><p>{product.brand} · {product.sku}</p><h2><Link href={`/products/${product.slug}`}>{preferences.locale === "th" ? product.nameTh : product.name}</Link></h2><span>{product.models.join(" / ")}</span></div><div className="quantity-stepper"><button onClick={() => updateCart(product.id, quantity - 1)} aria-label={t.decrease}><Minus /></button><span>{quantity}</span><button onClick={() => updateCart(product.id, quantity + 1)} aria-label={t.increase}><Plus /></button></div><strong>{formatMoney(product.priceThb * quantity, preferences.countryCode, preferences.locale)}</strong><button className="remove-line" onClick={() => removeFromCart(product.id)} aria-label={`${t.remove} ${product.name}`}><Trash2 /></button></article>)}</section><aside className="order-summary"><h2>{t.summary}</h2><div><span>{t.subtotal}</span><strong>{formatMoney(subtotal, preferences.countryCode, preferences.locale)}</strong></div><div><span>{t.shipping}</span><strong>{shipping === null ? t.internationalQuote : `${t.thaiShipping} ${formatMoney(shipping, preferences.countryCode, preferences.locale)}`}</strong></div><div className="summary-total"><span>{t.total}</span><strong>{shipping === null ? t.confirmedLater : formatMoney(subtotal + shipping, preferences.countryCode, preferences.locale)}</strong></div><p>{shipping === null ? t.internationalNote : t.thaiNote(formatMoney(shipping, "TH", preferences.locale))}</p><Link className="shop-primary-button" href={user ? "/checkout" : "/login?next=/checkout"}>{t.checkout} <ArrowRight /></Link><Link className="text-link" href="/products">{t.continueShopping}</Link></aside></div>}
  </main></CustomerShell>;
}
