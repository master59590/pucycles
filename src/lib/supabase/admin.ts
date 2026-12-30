import "server-only";

import { createClient as createSupabaseClient } from "@supabase/supabase-js";

export function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !serviceRoleKey) {
    throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  }

  const isNewSecretKey = serviceRoleKey.startsWith("sb_secret_");

  return createSupabaseClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    ...(isNewSecretKey
      ? {
          global: {
            fetch: (input, init) => {
              const headers = new Headers(init?.headers);
              headers.set("apikey", serviceRoleKey);
              if (headers.get("Authorization") === `Bearer ${serviceRoleKey}`) {
                headers.delete("Authorization");
              }
              return fetch(input, { ...init, headers });
            },
          },
        }
      : {}),
  });
}
