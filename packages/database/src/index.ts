import { createClient } from '@supabase/supabase-js';
import { normalizeSupabaseUrl } from './supabaseUrl';

export type UserRole = 'owner' | 'admin' | 'staff' | 'cashier' | 'kitchen' | 'driver';
export type OrderStatus = 'new' | 'confirmed' | 'in_preparation' | 'ready' | 'picked_up' | 'delivered' | 'cancelled';
export type PaymentStatus = 'pending' | 'authorized' | 'paid' | 'failed' | 'refunded';
export type PaymentMethod = 'cash' | 'card' | 'stripe' | 'paypal';
export type OrderChannel = 'online' | 'counter' | 'phone' | 'kiosk';

type Table<Row> = {
  Row: Row;
  Insert: Partial<Row>;
  Update: Partial<Row>;
  Relationships: [];
};

export interface Database {
  public: {
    Tables: {
      tenants: Table<Tenant>;
      tenant_users: Table<TenantUser>;
      categories: Table<Category>;
      products: Table<Product>;
      product_options: Table<ProductOption>;
      product_option_groups: Table<ProductOptionGroup>;
      product_option_group_items: Table<ProductOptionGroupItem>;
      product_option_group_products: Table<ProductOptionGroupProduct>;
      customers: Table<Customer>;
      customer_addresses: Table<CustomerAddress>;
      orders: Table<Order>;
      order_items: Table<OrderItem>;
      payments: Table<Payment>;
    };
    Views: Record<string, never>;
    Functions: Record<string, never>;
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
}

export interface Tenant {
  id: string;
  name: string;
  slug: string;
  domain: string | null;
  phone: string | null;
  email: string | null;
  address_line1: string | null;
  address_line2: string | null;
  postal_code: string | null;
  city: string | null;
  country_code: string;
  currency: string;
  timezone: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface TenantUser { tenant_id: string; user_id: string; role: UserRole; created_at: string; }
export interface Category { id: string; tenant_id: string; name: string; slug: string; description: string | null; sort_order: number; is_active: boolean; created_at: string; updated_at: string; }
export interface Product { id: string; tenant_id: string; category_id: string | null; name: string; slug: string; description: string | null; price_cents: number; image_url: string | null; is_available: boolean; is_sold_out: boolean; coming_soon: boolean; available_from: string | null; sort_order: number; created_at: string; updated_at: string; }
export interface ProductOption { id: string; tenant_id: string; product_id: string; name: string; price_delta_cents: number; is_active: boolean; sort_order: number; created_at: string; }
export interface ProductOptionGroup { id: string; tenant_id: string; name: string; description: string | null; min_selections: number; max_selections: number | null; is_required: boolean; is_active: boolean; sort_order: number; created_at: string; updated_at: string; }
export interface ProductOptionGroupItem { id: string; tenant_id: string; group_id: string; name: string; price_delta_cents: number; is_active: boolean; sort_order: number; created_at: string; }
export interface ProductOptionGroupProduct { tenant_id: string; product_id: string; group_id: string; sort_order: number; show_in_menus: boolean; }
export interface Customer { id: string; tenant_id: string; name: string; email: string | null; phone: string | null; created_at: string; updated_at: string; }
export interface CustomerAddress { id: string; tenant_id: string; customer_id: string; label: string | null; address_line1: string; address_line2: string | null; postal_code: string; city: string; country_code: string; created_at: string; }
export interface Order { id: string; tenant_id: string; customer_id: string | null; customer_name: string; customer_email: string | null; customer_phone: string | null; delivery_address: Record<string, unknown> | null; status: OrderStatus; channel?: OrderChannel; pickup_number?: number | null; payment_method: PaymentMethod; payment_status: PaymentStatus; subtotal_cents: number; delivery_fee_cents: number; discount_cents: number; total_cents: number; notes: string | null; external_reference: string | null; created_at: string; updated_at: string; }
export interface OrderItem { id: string; tenant_id: string; order_id: string; product_id: string | null; product_name: string; unit_price_cents: number; quantity: number; options: unknown[]; line_total_cents: number; created_at: string; }
export interface Payment { id: string; tenant_id: string; order_id: string; provider: string; provider_payment_id: string | null; status: PaymentStatus; amount_cents: number; currency: string; metadata: Record<string, unknown>; created_at: string; updated_at: string; }

export function createSupabaseClient(url: string, anonKey: string) {
  return createClient<Database>(normalizeSupabaseUrl(url), anonKey);
}
