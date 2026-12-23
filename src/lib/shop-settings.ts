import { unstable_cache } from "next/cache";
import { cache } from "react";
import { createPublicClient } from "@/lib/supabase/public";
import { defaultExchangeRates } from "@/data/commerce";
import type { CurrencyCode, ExchangeRates } from "@/types/shop";

export const DEFAULT_THAI_SHIPPING_FEE_THB = 120;

const fetchThaiShippingFeeCached = unstable_cache(
  async (): Promise<number> => {
    const supabase = createPublicClient();
    const { data, error } = await supabase.rpc("get_thai_shipping_fee");
    if (error || data === null) return DEFAULT_THAI_SHIPPING_FEE_THB;
    const fee = Number(data);
    return Number.isFinite(fee) && fee >= 0 ? fee : DEFAULT_THAI_SHIPPING_FEE_THB;
  },
  ["thai-shipping-fee-v1"],
  { revalidate: 60, tags: ["shop-settings"] },
);

export const getThaiShippingFee = cache(async (): Promise<number> => {
  return fetchThaiShippingFeeCached();
});

export const getExchangeRates = cache(async (): Promise<ExchangeRates> => {
  const supabase = createPublicClient();
  const { data, error } = await supabase.from("exchange_rates").select("currency, rate_from_thb");
  if (error || !data) return { ...defaultExchangeRates };
  const rates = { ...defaultExchangeRates };
  for (const row of data) {
    const currency = row.currency as CurrencyCode;
    const rate = Number(row.rate_from_thb);
    if (currency in rates && Number.isFinite(rate) && rate > 0) rates[currency] = rate;
  }
  return rates;
});
