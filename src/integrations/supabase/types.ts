export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      attribute_keys: {
        Row: {
          created_at: string
          id: string
          name: string
          sort_order: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          name: string
          sort_order?: number
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          sort_order?: number
        }
        Relationships: []
      }
      attribute_values: {
        Row: {
          attr_key: string
          attr_value: string
          created_at: string
          id: string
          sort_order: number
        }
        ComputedFields: never
        Insert: {
          attr_key: string
          attr_value: string
          created_at?: string
          id?: string
          sort_order?: number
        }
        Update: {
          attr_key?: string
          attr_value?: string
          created_at?: string
          id?: string
          sort_order?: number
        }
        Relationships: []
      }
      brands: {
        Row: {
          created_at: string
          id: string
          name: string
          slug: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          name: string
          slug: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          slug?: string
          updated_at?: string
        }
        Relationships: []
      }
      categories: {
        Row: {
          created_at: string
          id: string
          name: string
          parent_id: string | null
          slug: string
          sort_order: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          name: string
          parent_id?: string | null
          slug: string
          sort_order?: number
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          parent_id?: string | null
          slug?: string
          sort_order?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "categories_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
        ]
      }
      checkout_attempt_logs: {
        Row: {
          checkout_session_id: string | null
          created_at: string
          customer_email: string | null
          customer_name: string | null
          error_message: string | null
          id: string
          metadata: NonNullable<Json>
          payment_method: string
          provider_payment_id: string | null
          stage: string
          success: boolean
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          checkout_session_id?: string | null
          created_at?: string
          customer_email?: string | null
          customer_name?: string | null
          error_message?: string | null
          id?: string
          metadata?: NonNullable<Json>
          payment_method?: string
          provider_payment_id?: string | null
          stage: string
          success: boolean
          user_id?: string | null
        }
        Update: {
          checkout_session_id?: string | null
          created_at?: string
          customer_email?: string | null
          customer_name?: string | null
          error_message?: string | null
          id?: string
          metadata?: NonNullable<Json>
          payment_method?: string
          provider_payment_id?: string | null
          stage?: string
          success?: boolean
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "checkout_attempt_logs_checkout_session_id_fkey"
            columns: ["checkout_session_id"]
            isOneToOne: false
            referencedRelation: "checkout_sessions"
            referencedColumns: ["id"]
          },
        ]
      }
      checkout_customer_profiles: {
        Row: {
          asaas_customer_id: string | null
          billing_same_as_shipping: boolean
          cpf_cnpj: string
          created_at: string
          full_name: string
          invoice_email: string
          mobile_phone: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          asaas_customer_id?: string | null
          billing_same_as_shipping?: boolean
          cpf_cnpj: string
          created_at?: string
          full_name: string
          invoice_email: string
          mobile_phone: string
          updated_at?: string
          user_id: string
        }
        Update: {
          asaas_customer_id?: string | null
          billing_same_as_shipping?: boolean
          cpf_cnpj?: string
          created_at?: string
          full_name?: string
          invoice_email?: string
          mobile_phone?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      checkout_rate_limits: {
        Row: {
          key_hash: string
          request_count: number
          updated_at: string
          window_started_at: string
        }
        ComputedFields: never
        Insert: {
          key_hash: string
          request_count?: number
          updated_at?: string
          window_started_at?: string
        }
        Update: {
          key_hash?: string
          request_count?: number
          updated_at?: string
          window_started_at?: string
        }
        Relationships: []
      }
      checkout_sessions: {
        Row: {
          address_snapshot: NonNullable<Json>
          anonymous_access_token_expires_at: string | null
          anonymous_access_token_hash: string | null
          billing_address_snapshot: NonNullable<Json>
          checkout_version: string
          commission_percent: number
          created_at: string
          currency: string
          customer_snapshot: NonNullable<Json>
          customer_type: string
          discount: number
          franchise_payment_due_day: number | null
          franchise_payment_schedule_type: string | null
          franchise_payment_term_days: number | null
          id: string
          inventory_reserved_until: string | null
          invoice_purpose: string | null
          items_snapshot: NonNullable<Json>
          olist_invoice_checked_at: string | null
          olist_invoice_error: string | null
          olist_invoice_id: string | null
          olist_invoice_number: string | null
          olist_invoice_status: string | null
          olist_invoice_url: string | null
          olist_order_id: string | null
          olist_order_number: string | null
          olist_payment_sync_attempts: number
          olist_payment_sync_error: string | null
          olist_payment_sync_next_attempt_at: string | null
          olist_payment_synced_at: string | null
          olist_receivable_checked_at: string | null
          olist_receivable_error: string | null
          olist_receivable_id: string | null
          olist_twin_checked_at: string | null
          olist_twin_checks: number
          olist_twin_order_numbers: string | null
          olist_twin_reason: string | null
          olist_twin_status: string | null
          olist_twin_would_cancel: boolean | null
          pricing_snapshot: NonNullable<Json>
          referral_code: string | null
          referral_employee_name: string | null
          service_fee: number
          session_expires_at: string | null
          shipping_amount: number
          shipping_code: string | null
          shipping_method: string | null
          shopify_draft_order_id: string | null
          shopify_order_id: string | null
          status: string
          subtotal: number
          total: number
          updated_at: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          address_snapshot?: NonNullable<Json>
          anonymous_access_token_expires_at?: string | null
          anonymous_access_token_hash?: string | null
          billing_address_snapshot?: NonNullable<Json>
          checkout_version?: string
          commission_percent?: number
          created_at?: string
          currency?: string
          customer_snapshot?: NonNullable<Json>
          customer_type: string
          discount?: number
          franchise_payment_due_day?: number | null
          franchise_payment_schedule_type?: string | null
          franchise_payment_term_days?: number | null
          id?: string
          inventory_reserved_until?: string | null
          invoice_purpose?: string | null
          items_snapshot?: NonNullable<Json>
          olist_invoice_checked_at?: string | null
          olist_invoice_error?: string | null
          olist_invoice_id?: string | null
          olist_invoice_number?: string | null
          olist_invoice_status?: string | null
          olist_invoice_url?: string | null
          olist_order_id?: string | null
          olist_order_number?: string | null
          olist_payment_sync_attempts?: number
          olist_payment_sync_error?: string | null
          olist_payment_sync_next_attempt_at?: string | null
          olist_payment_synced_at?: string | null
          olist_receivable_checked_at?: string | null
          olist_receivable_error?: string | null
          olist_receivable_id?: string | null
          olist_twin_checked_at?: string | null
          olist_twin_checks?: number
          olist_twin_order_numbers?: string | null
          olist_twin_reason?: string | null
          olist_twin_status?: string | null
          olist_twin_would_cancel?: boolean | null
          pricing_snapshot?: NonNullable<Json>
          referral_code?: string | null
          referral_employee_name?: string | null
          service_fee?: number
          session_expires_at?: string | null
          shipping_amount?: number
          shipping_code?: string | null
          shipping_method?: string | null
          shopify_draft_order_id?: string | null
          shopify_order_id?: string | null
          status?: string
          subtotal: number
          total: number
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          address_snapshot?: NonNullable<Json>
          anonymous_access_token_expires_at?: string | null
          anonymous_access_token_hash?: string | null
          billing_address_snapshot?: NonNullable<Json>
          checkout_version?: string
          commission_percent?: number
          created_at?: string
          currency?: string
          customer_snapshot?: NonNullable<Json>
          customer_type?: string
          discount?: number
          franchise_payment_due_day?: number | null
          franchise_payment_schedule_type?: string | null
          franchise_payment_term_days?: number | null
          id?: string
          inventory_reserved_until?: string | null
          invoice_purpose?: string | null
          items_snapshot?: NonNullable<Json>
          olist_invoice_checked_at?: string | null
          olist_invoice_error?: string | null
          olist_invoice_id?: string | null
          olist_invoice_number?: string | null
          olist_invoice_status?: string | null
          olist_invoice_url?: string | null
          olist_order_id?: string | null
          olist_order_number?: string | null
          olist_payment_sync_attempts?: number
          olist_payment_sync_error?: string | null
          olist_payment_sync_next_attempt_at?: string | null
          olist_payment_synced_at?: string | null
          olist_receivable_checked_at?: string | null
          olist_receivable_error?: string | null
          olist_receivable_id?: string | null
          olist_twin_checked_at?: string | null
          olist_twin_checks?: number
          olist_twin_order_numbers?: string | null
          olist_twin_reason?: string | null
          olist_twin_status?: string | null
          olist_twin_would_cancel?: boolean | null
          pricing_snapshot?: NonNullable<Json>
          referral_code?: string | null
          referral_employee_name?: string | null
          service_fee?: number
          session_expires_at?: string | null
          shipping_amount?: number
          shipping_code?: string | null
          shipping_method?: string | null
          shopify_draft_order_id?: string | null
          shopify_order_id?: string | null
          status?: string
          subtotal?: number
          total?: number
          updated_at?: string
          user_id?: string | null
        }
        Relationships: []
      }
      club_members: {
        Row: {
          cpf: string | null
          created_at: string
          email: string
          id: string
          is_active: boolean
          name: string | null
          phone: string | null
          source: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          cpf?: string | null
          created_at?: string
          email: string
          id?: string
          is_active?: boolean
          name?: string | null
          phone?: string | null
          source?: string
          updated_at?: string
        }
        Update: {
          cpf?: string | null
          created_at?: string
          email?: string
          id?: string
          is_active?: boolean
          name?: string | null
          phone?: string | null
          source?: string
          updated_at?: string
        }
        Relationships: []
      }
      commission_blocked_customers: {
        Row: {
          created_at: string
          created_by: string | null
          email: string
          id: string
          reason: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          email: string
          id?: string
          reason?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          email?: string
          id?: string
          reason?: string | null
        }
        Relationships: []
      }
      commission_rules: {
        Row: {
          category_id: string | null
          created_at: string
          id: string
          percent: number
          scope: string
          shopify_product_id: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          category_id?: string | null
          created_at?: string
          id?: string
          percent: number
          scope: string
          shopify_product_id?: string | null
          updated_at?: string
        }
        Update: {
          category_id?: string | null
          created_at?: string
          id?: string
          percent?: number
          scope?: string
          shopify_product_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "commission_rules_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
        ]
      }
      commission_settings: {
        Row: {
          id: boolean
          store_percent: number
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          id?: boolean
          store_percent?: number
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          id?: boolean
          store_percent?: number
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      cron_worker_credentials: {
        Row: {
          created_at: string
          id: boolean
          token: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: boolean
          token?: string
        }
        Update: {
          created_at?: string
          id?: boolean
          token?: string
        }
        Relationships: []
      }
      customer_addresses: {
        Row: {
          address1: string
          address2: string | null
          city: string
          country_code: string
          created_at: string
          id: string
          is_default_billing: boolean
          is_default_shipping: boolean
          label: string
          neighborhood: string
          number: string
          postal_code: string
          province_code: string
          recipient_name: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          address1: string
          address2?: string | null
          city: string
          country_code?: string
          created_at?: string
          id?: string
          is_default_billing?: boolean
          is_default_shipping?: boolean
          label?: string
          neighborhood: string
          number: string
          postal_code: string
          province_code: string
          recipient_name: string
          updated_at?: string
          user_id: string
        }
        Update: {
          address1?: string
          address2?: string | null
          city?: string
          country_code?: string
          created_at?: string
          id?: string
          is_default_billing?: boolean
          is_default_shipping?: boolean
          label?: string
          neighborhood?: string
          number?: string
          postal_code?: string
          province_code?: string
          recipient_name?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      customer_payment_methods: {
        Row: {
          brand: string | null
          created_at: string
          holder_name: string | null
          id: string
          is_default: boolean
          last_four: string
          provider: string
          provider_customer_id: string
          revoked_at: string | null
          token_ciphertext: string
          token_iv: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          brand?: string | null
          created_at?: string
          holder_name?: string | null
          id?: string
          is_default?: boolean
          last_four: string
          provider?: string
          provider_customer_id: string
          revoked_at?: string | null
          token_ciphertext: string
          token_iv: string
          updated_at?: string
          user_id: string
        }
        Update: {
          brand?: string | null
          created_at?: string
          holder_name?: string | null
          id?: string
          is_default?: boolean
          last_four?: string
          provider?: string
          provider_customer_id?: string
          revoked_at?: string | null
          token_ciphertext?: string
          token_iv?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      customer_prices: {
        Row: {
          created_at: string
          previous_price: number | null
          price: number
          price_changed_at: string | null
          shopify_product_id: string
          shopify_variant_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          previous_price?: number | null
          price: number
          price_changed_at?: string | null
          shopify_product_id: string
          shopify_variant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          previous_price?: number | null
          price?: number
          price_changed_at?: string | null
          shopify_product_id?: string
          shopify_variant_id?: string
          updated_at?: string
        }
        Relationships: []
      }
      employee_referral_codes: {
        Row: {
          active: boolean
          code: string
          created_at: string
          employee_name: string | null
          id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          code: string
          created_at?: string
          employee_name?: string | null
          id?: string
          updated_at?: string
        }
        Update: {
          active?: boolean
          code?: string
          created_at?: string
          employee_name?: string | null
          id?: string
          updated_at?: string
        }
        Relationships: []
      }
      featured_products: {
        Row: {
          created_at: string
          id: string
          shopify_product_id: string
          sort_order: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          shopify_product_id: string
          sort_order?: number
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          shopify_product_id?: string
          sort_order?: number
          updated_at?: string
        }
        Relationships: []
      }
      franchise_credit_accounts: {
        Row: {
          block_on_any_open_invoice: boolean
          blocked_at: string | null
          blocked_reason: string | null
          created_at: string
          credit_limit: number | null
          manually_blocked: boolean
          payment_due_day: number | null
          payment_schedule_type: string
          payment_term_days: number
          payment_term_updated_at: string | null
          payment_term_updated_by: string | null
          skip_payment_block: boolean
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          block_on_any_open_invoice?: boolean
          blocked_at?: string | null
          blocked_reason?: string | null
          created_at?: string
          credit_limit?: number | null
          manually_blocked?: boolean
          payment_due_day?: number | null
          payment_schedule_type?: string
          payment_term_days?: number
          payment_term_updated_at?: string | null
          payment_term_updated_by?: string | null
          skip_payment_block?: boolean
          updated_at?: string
          user_id: string
        }
        Update: {
          block_on_any_open_invoice?: boolean
          blocked_at?: string | null
          blocked_reason?: string | null
          created_at?: string
          credit_limit?: number | null
          manually_blocked?: boolean
          payment_due_day?: number | null
          payment_schedule_type?: string
          payment_term_days?: number
          payment_term_updated_at?: string | null
          payment_term_updated_by?: string | null
          skip_payment_block?: boolean
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      franchise_open_orders: {
        Row: {
          checkout_session_id: string | null
          created_at: string
          id: string
          items: NonNullable<Json>
          reserved_until: string
          shopify_draft_order_id: string
          status: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          checkout_session_id?: string | null
          created_at?: string
          id?: string
          items?: NonNullable<Json>
          reserved_until: string
          shopify_draft_order_id: string
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          checkout_session_id?: string | null
          created_at?: string
          id?: string
          items?: NonNullable<Json>
          reserved_until?: string
          shopify_draft_order_id?: string
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "franchise_open_orders_checkout_session_id_fkey"
            columns: ["checkout_session_id"]
            isOneToOne: false
            referencedRelation: "checkout_sessions"
            referencedColumns: ["id"]
          },
        ]
      }
      franchise_price_review_requests: {
        Row: {
          id: string
          requested_at: string
          review_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          id?: string
          requested_at?: string
          review_id: string
          user_id: string
        }
        Update: {
          id?: string
          requested_at?: string
          review_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "franchise_price_review_requests_review_id_fkey"
            columns: ["review_id"]
            isOneToOne: false
            referencedRelation: "franchise_price_reviews"
            referencedColumns: ["id"]
          },
        ]
      }
      franchise_price_reviews: {
        Row: {
          block_count: number
          catalog_price: number | null
          created_at: string
          decided_at: string | null
          decided_by: string | null
          decided_by_email: string | null
          decision_cost: number | null
          decision_note: string | null
          first_blocked_at: string
          id: string
          last_blocked_at: string
          product_title: string | null
          reason: string
          requested_at: string | null
          shopify_product_id: string | null
          shopify_variant_id: string
          sku: string | null
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          block_count?: number
          catalog_price?: number | null
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          decided_by_email?: string | null
          decision_cost?: number | null
          decision_note?: string | null
          first_blocked_at?: string
          id?: string
          last_blocked_at?: string
          product_title?: string | null
          reason: string
          requested_at?: string | null
          shopify_product_id?: string | null
          shopify_variant_id: string
          sku?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          block_count?: number
          catalog_price?: number | null
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          decided_by_email?: string | null
          decision_cost?: number | null
          decision_note?: string | null
          first_blocked_at?: string
          id?: string
          last_blocked_at?: string
          product_title?: string | null
          reason?: string
          requested_at?: string | null
          shopify_product_id?: string | null
          shopify_variant_id?: string
          sku?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: []
      }
      franchise_prices: {
        Row: {
          created_at: string
          previous_price: number | null
          price: number
          price_changed_at: string | null
          price_origin: string
          shopify_product_id: string
          shopify_variant_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          previous_price?: number | null
          price: number
          price_changed_at?: string | null
          price_origin?: string
          shopify_product_id: string
          shopify_variant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          previous_price?: number | null
          price?: number
          price_changed_at?: string | null
          price_origin?: string
          shopify_product_id?: string
          shopify_variant_id?: string
          updated_at?: string
        }
        Relationships: []
      }
      hero_banners: {
        Row: {
          active: boolean
          created_at: string
          id: string
          image_path: string
          link_url: string | null
          sort_order: number
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          id?: string
          image_path: string
          link_url?: string | null
          sort_order?: number
        }
        Update: {
          active?: boolean
          created_at?: string
          id?: string
          image_path?: string
          link_url?: string | null
          sort_order?: number
        }
        Relationships: []
      }
      olist_api_rate: {
        Row: {
          blocked_until: string | null
          blocks_today: number
          calls: number
          calls_today: number
          id: boolean
          last_blocked_at: string | null
          stats_day: string
          throttled_today: number
          window_start: string
        }
        ComputedFields: never
        Insert: {
          blocked_until?: string | null
          blocks_today?: number
          calls?: number
          calls_today?: number
          id?: boolean
          last_blocked_at?: string | null
          stats_day?: string
          throttled_today?: number
          window_start?: string
        }
        Update: {
          blocked_until?: string | null
          blocks_today?: number
          calls?: number
          calls_today?: number
          id?: boolean
          last_blocked_at?: string | null
          stats_day?: string
          throttled_today?: number
          window_start?: string
        }
        Relationships: []
      }
      olist_catalog_runs: {
        Row: {
          applied: number
          changed: number
          created_by: string | null
          error: string | null
          exceptions: number
          failed: number
          finished_at: string | null
          id: string
          kind: string
          not_found: number
          pages: number
          price_lists: number
          products: number
          started_at: string
          status: string
        }
        ComputedFields: never
        Insert: {
          applied?: number
          changed?: number
          created_by?: string | null
          error?: string | null
          exceptions?: number
          failed?: number
          finished_at?: string | null
          id?: string
          kind: string
          not_found?: number
          pages?: number
          price_lists?: number
          products?: number
          started_at?: string
          status?: string
        }
        Update: {
          applied?: number
          changed?: number
          created_by?: string | null
          error?: string | null
          exceptions?: number
          failed?: number
          finished_at?: string | null
          id?: string
          kind?: string
          not_found?: number
          pages?: number
          price_lists?: number
          products?: number
          started_at?: string
          status?: string
        }
        Relationships: []
      }
      olist_cost_diffs: {
        Row: {
          checked_at: string
          olist_cost: number | null
          olist_product_id: string | null
          plan_after: number | null
          plan_before: number | null
          reason: string | null
          sale_price: number | null
          shopify_product_id: string | null
          shopify_variant_id: string
          site_cost: number | null
          sku: string | null
          status: string
        }
        ComputedFields: never
        Insert: {
          checked_at?: string
          olist_cost?: number | null
          olist_product_id?: string | null
          plan_after?: number | null
          plan_before?: number | null
          reason?: string | null
          sale_price?: number | null
          shopify_product_id?: string | null
          shopify_variant_id: string
          site_cost?: number | null
          sku?: string | null
          status: string
        }
        Update: {
          checked_at?: string
          olist_cost?: number | null
          olist_product_id?: string | null
          plan_after?: number | null
          plan_before?: number | null
          reason?: string | null
          sale_price?: number | null
          shopify_product_id?: string | null
          shopify_variant_id?: string
          site_cost?: number | null
          sku?: string | null
          status?: string
        }
        Relationships: []
      }
      olist_oauth_states: {
        Row: {
          created_at: string
          expires_at: string
          state_hash: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          expires_at: string
          state_hash: string
          user_id: string
        }
        Update: {
          created_at?: string
          expires_at?: string
          state_hash?: string
          user_id?: string
        }
        Relationships: []
      }
      olist_oauth_tokens: {
        Row: {
          access_expires_at: string | null
          access_token: string | null
          connected_at: string | null
          connected_by: string | null
          id: boolean
          last_error: string | null
          last_error_at: string | null
          refresh_expires_at: string | null
          refresh_lock_until: string | null
          refresh_token: string | null
          refreshed_at: string | null
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          access_expires_at?: string | null
          access_token?: string | null
          connected_at?: string | null
          connected_by?: string | null
          id?: boolean
          last_error?: string | null
          last_error_at?: string | null
          refresh_expires_at?: string | null
          refresh_lock_until?: string | null
          refresh_token?: string | null
          refreshed_at?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          access_expires_at?: string | null
          access_token?: string | null
          connected_at?: string | null
          connected_by?: string | null
          id?: boolean
          last_error?: string | null
          last_error_at?: string | null
          refresh_expires_at?: string | null
          refresh_lock_until?: string | null
          refresh_token?: string | null
          refreshed_at?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: []
      }
      olist_plan_list_backup: {
        Row: {
          adjustment: number
          created_at: string
          description: string
          exception_count: number
          exceptions: NonNullable<Json>
          id: string
          list_id: string
        }
        ComputedFields: never
        Insert: {
          adjustment: number
          created_at?: string
          description: string
          exception_count: number
          exceptions: NonNullable<Json>
          id?: string
          list_id: string
        }
        Update: {
          adjustment?: number
          created_at?: string
          description?: string
          exception_count?: number
          exceptions?: NonNullable<Json>
          id?: string
          list_id?: string
        }
        Relationships: []
      }
      olist_plan_push: {
        Row: {
          approved_by: string | null
          attempts: number
          claimed_from: string | null
          created_at: string
          done_at: string | null
          expected_olist_price: number | null
          expected_site_price: number | null
          had_exception_before: boolean | null
          id: string
          next_attempt_at: string | null
          olist_full_before: number | null
          olist_price_after: number | null
          olist_price_before: number | null
          olist_product_id: string | null
          origin: string
          plan_price: number | null
          reason: string | null
          shopify_product_id: string | null
          shopify_variant_id: string
          sku: string | null
          status: string
        }
        ComputedFields: never
        Insert: {
          approved_by?: string | null
          attempts?: number
          claimed_from?: string | null
          created_at?: string
          done_at?: string | null
          expected_olist_price?: number | null
          expected_site_price?: number | null
          had_exception_before?: boolean | null
          id?: string
          next_attempt_at?: string | null
          olist_full_before?: number | null
          olist_price_after?: number | null
          olist_price_before?: number | null
          olist_product_id?: string | null
          origin?: string
          plan_price?: number | null
          reason?: string | null
          shopify_product_id?: string | null
          shopify_variant_id: string
          sku?: string | null
          status: string
        }
        Update: {
          approved_by?: string | null
          attempts?: number
          claimed_from?: string | null
          created_at?: string
          done_at?: string | null
          expected_olist_price?: number | null
          expected_site_price?: number | null
          had_exception_before?: boolean | null
          id?: string
          next_attempt_at?: string | null
          olist_full_before?: number | null
          olist_price_after?: number | null
          olist_price_before?: number | null
          olist_product_id?: string | null
          origin?: string
          plan_price?: number | null
          reason?: string | null
          shopify_product_id?: string | null
          shopify_variant_id?: string
          sku?: string | null
          status?: string
        }
        Relationships: []
      }
      olist_plan_settings: {
        Row: {
          alert: string | null
          alert_at: string | null
          cost_apply_mode: string
          cost_read_enabled: boolean
          cost_read_minutes: number
          id: boolean
          list_write_mode: string
          plan_auto_enabled: boolean
          plan_max_auto_change_percent: number
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          alert?: string | null
          alert_at?: string | null
          cost_apply_mode?: string
          cost_read_enabled?: boolean
          cost_read_minutes?: number
          id?: boolean
          list_write_mode?: string
          plan_auto_enabled?: boolean
          plan_max_auto_change_percent?: number
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          alert?: string | null
          alert_at?: string | null
          cost_apply_mode?: string
          cost_read_enabled?: boolean
          cost_read_minutes?: number
          id?: boolean
          list_write_mode?: string
          plan_auto_enabled?: boolean
          plan_max_auto_change_percent?: number
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      olist_price_audit: {
        Row: {
          checked_at: string
          difference: number | null
          noted_olist_price: number | null
          noted_site_price: number | null
          olist_price: number | null
          olist_product_id: string | null
          reason: string
          shopify_product_id: string
          shopify_variant_id: string
          site_price: number | null
          sku: string | null
          status: string
        }
        ComputedFields: never
        Insert: {
          checked_at?: string
          difference?: number | null
          noted_olist_price?: number | null
          noted_site_price?: number | null
          olist_price?: number | null
          olist_product_id?: string | null
          reason: string
          shopify_product_id: string
          shopify_variant_id: string
          site_price?: number | null
          sku?: string | null
          status?: string
        }
        Update: {
          checked_at?: string
          difference?: number | null
          noted_olist_price?: number | null
          noted_site_price?: number | null
          olist_price?: number | null
          olist_product_id?: string | null
          reason?: string
          shopify_product_id?: string
          shopify_variant_id?: string
          site_price?: number | null
          sku?: string | null
          status?: string
        }
        Relationships: []
      }
      olist_price_audit_products: {
        Row: {
          checked_at: string
          shopify_product_id: string
        }
        ComputedFields: never
        Insert: {
          checked_at?: string
          shopify_product_id: string
        }
        Update: {
          checked_at?: string
          shopify_product_id?: string
        }
        Relationships: []
      }
      olist_price_list_exceptions: {
        Row: {
          fetched_at: string
          olist_price_list_id: string
          olist_product_id: string
          price: number | null
          promo_price: number | null
          run_id: string | null
        }
        ComputedFields: never
        Insert: {
          fetched_at?: string
          olist_price_list_id: string
          olist_product_id: string
          price?: number | null
          promo_price?: number | null
          run_id?: string | null
        }
        Update: {
          fetched_at?: string
          olist_price_list_id?: string
          olist_product_id?: string
          price?: number | null
          promo_price?: number | null
          run_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "olist_price_list_exceptions_olist_price_list_id_fkey"
            columns: ["olist_price_list_id"]
            isOneToOne: false
            referencedRelation: "olist_price_lists"
            referencedColumns: ["olist_price_list_id"]
          },
        ]
      }
      olist_price_list_exceptions_stage: {
        Row: {
          fetched_at: string
          olist_price_list_id: string
          olist_product_id: string
          price: number | null
          promo_price: number | null
          run_id: string
        }
        ComputedFields: never
        Insert: {
          fetched_at?: string
          olist_price_list_id: string
          olist_product_id: string
          price?: number | null
          promo_price?: number | null
          run_id: string
        }
        Update: {
          fetched_at?: string
          olist_price_list_id?: string
          olist_product_id?: string
          price?: number | null
          promo_price?: number | null
          run_id?: string
        }
        Relationships: []
      }
      olist_price_lists: {
        Row: {
          adjustment_percent: number
          fetched_at: string
          name: string
          olist_price_list_id: string
          run_id: string | null
        }
        ComputedFields: never
        Insert: {
          adjustment_percent?: number
          fetched_at?: string
          name?: string
          olist_price_list_id: string
          run_id?: string | null
        }
        Update: {
          adjustment_percent?: number
          fetched_at?: string
          name?: string
          olist_price_list_id?: string
          run_id?: string | null
        }
        Relationships: []
      }
      olist_price_lists_stage: {
        Row: {
          adjustment_percent: number
          fetched_at: string
          name: string
          olist_price_list_id: string
          run_id: string
        }
        ComputedFields: never
        Insert: {
          adjustment_percent?: number
          fetched_at?: string
          name?: string
          olist_price_list_id: string
          run_id: string
        }
        Update: {
          adjustment_percent?: number
          fetched_at?: string
          name?: string
          olist_price_list_id?: string
          run_id?: string
        }
        Relationships: []
      }
      olist_price_push: {
        Row: {
          approved_by: string | null
          attempts: number
          claimed_from: string | null
          created_at: string
          done_at: string | null
          expected_olist_price: number | null
          expected_site_price: number | null
          id: string
          next_attempt_at: string | null
          olist_price_after: number | null
          olist_price_before: number | null
          olist_product_id: string | null
          origin: string
          reason: string | null
          shopify_product_id: string | null
          shopify_variant_id: string
          site_price: number | null
          sku: string | null
          status: string
        }
        ComputedFields: never
        Insert: {
          approved_by?: string | null
          attempts?: number
          claimed_from?: string | null
          created_at?: string
          done_at?: string | null
          expected_olist_price?: number | null
          expected_site_price?: number | null
          id?: string
          next_attempt_at?: string | null
          olist_price_after?: number | null
          olist_price_before?: number | null
          olist_product_id?: string | null
          origin?: string
          reason?: string | null
          shopify_product_id?: string | null
          shopify_variant_id: string
          site_price?: number | null
          sku?: string | null
          status: string
        }
        Update: {
          approved_by?: string | null
          attempts?: number
          claimed_from?: string | null
          created_at?: string
          done_at?: string | null
          expected_olist_price?: number | null
          expected_site_price?: number | null
          id?: string
          next_attempt_at?: string | null
          olist_price_after?: number | null
          olist_price_before?: number | null
          olist_product_id?: string | null
          origin?: string
          reason?: string | null
          shopify_product_id?: string | null
          shopify_variant_id?: string
          site_price?: number | null
          sku?: string | null
          status?: string
        }
        Relationships: []
      }
      olist_price_settings: {
        Row: {
          audit_enabled: boolean
          auto_enabled: boolean
          id: boolean
          max_auto_change_percent: number
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          audit_enabled?: boolean
          auto_enabled?: boolean
          id?: boolean
          max_auto_change_percent?: number
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          audit_enabled?: boolean
          auto_enabled?: boolean
          id?: boolean
          max_auto_change_percent?: number
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      olist_product_snapshot: {
        Row: {
          cost: number | null
          fetched_at: string
          name: string
          olist_product_id: string
          price: number | null
          promo_price: number | null
          run_id: string | null
          sku: string
          sku_key: string
          status: string | null
          variation_type: string | null
        }
        ComputedFields: never
        Insert: {
          cost?: number | null
          fetched_at?: string
          name?: string
          olist_product_id: string
          price?: number | null
          promo_price?: number | null
          run_id?: string | null
          sku?: string
          sku_key?: string
          status?: string | null
          variation_type?: string | null
        }
        Update: {
          cost?: number | null
          fetched_at?: string
          name?: string
          olist_product_id?: string
          price?: number | null
          promo_price?: number | null
          run_id?: string | null
          sku?: string
          sku_key?: string
          status?: string | null
          variation_type?: string | null
        }
        Relationships: []
      }
      olist_product_snapshot_stage: {
        Row: {
          cost: number | null
          fetched_at: string
          name: string
          olist_product_id: string
          price: number | null
          promo_price: number | null
          run_id: string
          sku: string
          sku_key: string
          status: string | null
          variation_type: string | null
        }
        ComputedFields: never
        Insert: {
          cost?: number | null
          fetched_at?: string
          name?: string
          olist_product_id: string
          price?: number | null
          promo_price?: number | null
          run_id: string
          sku?: string
          sku_key?: string
          status?: string | null
          variation_type?: string | null
        }
        Update: {
          cost?: number | null
          fetched_at?: string
          name?: string
          olist_product_id?: string
          price?: number | null
          promo_price?: number | null
          run_id?: string
          sku?: string
          sku_key?: string
          status?: string | null
          variation_type?: string | null
        }
        Relationships: []
      }
      olist_sync_state: {
        Row: {
          details: Json | null
          key: string
          updated_at: string
          value: string | null
        }
        ComputedFields: never
        Insert: {
          details?: Json | null
          key: string
          updated_at?: string
          value?: string | null
        }
        Update: {
          details?: Json | null
          key?: string
          updated_at?: string
          value?: string | null
        }
        Relationships: []
      }
      olist_webhook_events: {
        Row: {
          attempts: number
          dedupe_key: string
          event: string
          id: number
          last_error: string | null
          payload: NonNullable<Json>
          processed_at: string | null
          received_at: string
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          dedupe_key: string
          event: string
          id?: never
          last_error?: string | null
          payload: NonNullable<Json>
          processed_at?: string | null
          received_at?: string
        }
        Update: {
          attempts?: number
          dedupe_key?: string
          event?: string
          id?: never
          last_error?: string | null
          payload?: NonNullable<Json>
          processed_at?: string | null
          received_at?: string
        }
        Relationships: []
      }
      payment_actions: {
        Row: {
          action_type: string
          attempts: number
          created_at: string
          id: string
          locked_at: string | null
          next_attempt_at: string | null
          payment_id: string
          processed_at: string | null
          processing_error: string | null
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          action_type: string
          attempts?: number
          created_at?: string
          id?: string
          locked_at?: string | null
          next_attempt_at?: string | null
          payment_id: string
          processed_at?: string | null
          processing_error?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          action_type?: string
          attempts?: number
          created_at?: string
          id?: string
          locked_at?: string | null
          next_attempt_at?: string | null
          payment_id?: string
          processed_at?: string | null
          processing_error?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "payment_actions_payment_id_fkey"
            columns: ["payment_id"]
            isOneToOne: false
            referencedRelation: "payments"
            referencedColumns: ["id"]
          },
        ]
      }
      payment_events: {
        Row: {
          attempts: number
          event_type: string
          id: string
          locked_at: string | null
          next_attempt_at: string | null
          payload: NonNullable<Json>
          processed_at: string | null
          processing_error: string | null
          provider: string
          provider_event_id: string
          provider_payment_id: string | null
          received_at: string
          status: string
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          event_type: string
          id?: string
          locked_at?: string | null
          next_attempt_at?: string | null
          payload: NonNullable<Json>
          processed_at?: string | null
          processing_error?: string | null
          provider: string
          provider_event_id: string
          provider_payment_id?: string | null
          received_at?: string
          status?: string
        }
        Update: {
          attempts?: number
          event_type?: string
          id?: string
          locked_at?: string | null
          next_attempt_at?: string | null
          payload?: NonNullable<Json>
          processed_at?: string | null
          processing_error?: string | null
          provider?: string
          provider_event_id?: string
          provider_payment_id?: string | null
          received_at?: string
          status?: string
        }
        Relationships: []
      }
      payments: {
        Row: {
          amount: number
          attempt_number: number
          checkout_session_id: string
          confirmed_at: string | null
          created_at: string
          due_date: string | null
          external_reference: string
          id: string
          is_active: boolean
          method: string
          pix_expires_at: string | null
          provider: string
          provider_customer_id: string | null
          provider_deleted_at: string | null
          provider_expires_at: string | null
          provider_payment_id: string | null
          provider_payment_url: string | null
          raw_status: string | null
          received_at: string | null
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          attempt_number: number
          checkout_session_id: string
          confirmed_at?: string | null
          created_at?: string
          due_date?: string | null
          external_reference: string
          id?: string
          is_active?: boolean
          method: string
          pix_expires_at?: string | null
          provider: string
          provider_customer_id?: string | null
          provider_deleted_at?: string | null
          provider_expires_at?: string | null
          provider_payment_id?: string | null
          provider_payment_url?: string | null
          raw_status?: string | null
          received_at?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          amount?: number
          attempt_number?: number
          checkout_session_id?: string
          confirmed_at?: string | null
          created_at?: string
          due_date?: string | null
          external_reference?: string
          id?: string
          is_active?: boolean
          method?: string
          pix_expires_at?: string | null
          provider?: string
          provider_customer_id?: string | null
          provider_deleted_at?: string | null
          provider_expires_at?: string | null
          provider_payment_id?: string | null
          provider_payment_url?: string | null
          raw_status?: string | null
          received_at?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "payments_checkout_session_id_fkey"
            columns: ["checkout_session_id"]
            isOneToOne: false
            referencedRelation: "checkout_sessions"
            referencedColumns: ["id"]
          },
        ]
      }
      price_value_history: {
        Row: {
          changed_at: string
          id: string
          kind: string
          new_value: number | null
          old_value: number | null
          shopify_variant_id: string
        }
        ComputedFields: never
        Insert: {
          changed_at?: string
          id?: string
          kind: string
          new_value?: number | null
          old_value?: number | null
          shopify_variant_id: string
        }
        Update: {
          changed_at?: string
          id?: string
          kind?: string
          new_value?: number | null
          old_value?: number | null
          shopify_variant_id?: string
        }
        Relationships: []
      }
      print_jobs: {
        Row: {
          created_at: string
          error_message: string | null
          id: string
          order_id: string
          order_name: string
          printed_at: string | null
          source: string
          status: string
          zpl: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          error_message?: string | null
          id?: string
          order_id: string
          order_name: string
          printed_at?: string | null
          source?: string
          status?: string
          zpl: string
        }
        Update: {
          created_at?: string
          error_message?: string | null
          id?: string
          order_id?: string
          order_name?: string
          printed_at?: string | null
          source?: string
          status?: string
          zpl?: string
        }
        Relationships: []
      }
      product_attributes: {
        Row: {
          attr_key: string
          attr_value: string
          created_at: string
          id: string
          shopify_product_id: string
          sort_order: number
        }
        ComputedFields: never
        Insert: {
          attr_key: string
          attr_value: string
          created_at?: string
          id?: string
          shopify_product_id: string
          sort_order?: number
        }
        Update: {
          attr_key?: string
          attr_value?: string
          created_at?: string
          id?: string
          shopify_product_id?: string
          sort_order?: number
        }
        Relationships: []
      }
      product_audience: {
        Row: {
          audience: string
          created_at: string
          shopify_product_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          audience?: string
          created_at?: string
          shopify_product_id: string
          updated_at?: string
        }
        Update: {
          audience?: string
          created_at?: string
          shopify_product_id?: string
          updated_at?: string
        }
        Relationships: []
      }
      product_categories: {
        Row: {
          category_id: string
          created_at: string
          id: string
          shopify_product_id: string
        }
        ComputedFields: never
        Insert: {
          category_id: string
          created_at?: string
          id?: string
          shopify_product_id: string
        }
        Update: {
          category_id?: string
          created_at?: string
          id?: string
          shopify_product_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_categories_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
        ]
      }
      product_content: {
        Row: {
          brand_id: string | null
          created_at: string
          description: string | null
          id: string
          shopify_product_id: string
          specifications: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          brand_id?: string | null
          created_at?: string
          description?: string | null
          id?: string
          shopify_product_id: string
          specifications?: string | null
          updated_at?: string
        }
        Update: {
          brand_id?: string | null
          created_at?: string
          description?: string | null
          id?: string
          shopify_product_id?: string
          specifications?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_content_brand_id_fkey"
            columns: ["brand_id"]
            isOneToOne: false
            referencedRelation: "brands"
            referencedColumns: ["id"]
          },
        ]
      }
      product_cost_history: {
        Row: {
          changed_at: string
          id: string
          new_cost: number
          old_cost: number | null
          shopify_variant_id: string
          source: string
        }
        ComputedFields: never
        Insert: {
          changed_at?: string
          id?: string
          new_cost: number
          old_cost?: number | null
          shopify_variant_id: string
          source?: string
        }
        Update: {
          changed_at?: string
          id?: string
          new_cost?: number
          old_cost?: number | null
          shopify_variant_id?: string
          source?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_cost_history_shopify_variant_id_fkey"
            columns: ["shopify_variant_id"]
            isOneToOne: false
            referencedRelation: "product_costs"
            referencedColumns: ["shopify_variant_id"]
          },
        ]
      }
      product_costs: {
        Row: {
          cost: number
          cost_changed_at: string | null
          created_at: string
          package_weight_kg: number | null
          previous_cost: number | null
          shopify_product_id: string
          shopify_variant_id: string
          sku: string
          source: string
          synced_at: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          cost: number
          cost_changed_at?: string | null
          created_at?: string
          package_weight_kg?: number | null
          previous_cost?: number | null
          shopify_product_id: string
          shopify_variant_id: string
          sku: string
          source?: string
          synced_at?: string
          updated_at?: string
        }
        Update: {
          cost?: number
          cost_changed_at?: string | null
          created_at?: string
          package_weight_kg?: number | null
          previous_cost?: number | null
          shopify_product_id?: string
          shopify_variant_id?: string
          sku?: string
          source?: string
          synced_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      product_detail_profile_attributes: {
        Row: {
          attr_key: string
          attr_value: string
          id: string
          profile_id: string
          sort_order: number
        }
        ComputedFields: never
        Insert: {
          attr_key: string
          attr_value: string
          id?: string
          profile_id: string
          sort_order?: number
        }
        Update: {
          attr_key?: string
          attr_value?: string
          id?: string
          profile_id?: string
          sort_order?: number
        }
        Relationships: [
          {
            foreignKeyName: "product_detail_profile_attributes_profile_id_fkey"
            columns: ["profile_id"]
            isOneToOne: false
            referencedRelation: "product_detail_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      product_detail_profile_categories: {
        Row: {
          category_id: string
          profile_id: string
        }
        ComputedFields: never
        Insert: {
          category_id: string
          profile_id: string
        }
        Update: {
          category_id?: string
          profile_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_detail_profile_categories_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_detail_profile_categories_profile_id_fkey"
            columns: ["profile_id"]
            isOneToOne: false
            referencedRelation: "product_detail_profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      product_detail_profiles: {
        Row: {
          brand_id: string | null
          created_at: string
          id: string
          name: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          brand_id?: string | null
          created_at?: string
          id?: string
          name: string
          updated_at?: string
        }
        Update: {
          brand_id?: string | null
          created_at?: string
          id?: string
          name?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_detail_profiles_brand_id_fkey"
            columns: ["brand_id"]
            isOneToOne: false
            referencedRelation: "brands"
            referencedColumns: ["id"]
          },
        ]
      }
      product_variation_groups: {
        Row: {
          created_at: string
          id: string
          name: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          name: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
        }
        Relationships: []
      }
      product_variation_items: {
        Row: {
          created_at: string
          group_id: string
          id: string
          label: string
          shopify_product_handle: string
          shopify_product_id: string
          shopify_product_title: string
          sort_order: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          group_id: string
          id?: string
          label: string
          shopify_product_handle: string
          shopify_product_id: string
          shopify_product_title: string
          sort_order?: number
        }
        Update: {
          created_at?: string
          group_id?: string
          id?: string
          label?: string
          shopify_product_handle?: string
          shopify_product_id?: string
          shopify_product_title?: string
          sort_order?: number
        }
        Relationships: [
          {
            foreignKeyName: "product_variation_items_group_id_fkey"
            columns: ["group_id"]
            isOneToOne: false
            referencedRelation: "product_variation_groups"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          acquisition_source: string | null
          cnpj: string | null
          company_legal_name: string | null
          company_trade_name: string | null
          cpf: string | null
          created_at: string
          email: string | null
          id: string
          is_franchisee: boolean
          name: string | null
          person_type: string
          referral_code: string | null
          state_registration: string | null
          state_registration_indicator: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          acquisition_source?: string | null
          cnpj?: string | null
          company_legal_name?: string | null
          company_trade_name?: string | null
          cpf?: string | null
          created_at?: string
          email?: string | null
          id?: string
          is_franchisee?: boolean
          name?: string | null
          person_type?: string
          referral_code?: string | null
          state_registration?: string | null
          state_registration_indicator?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          acquisition_source?: string | null
          cnpj?: string | null
          company_legal_name?: string | null
          company_trade_name?: string | null
          cpf?: string | null
          created_at?: string
          email?: string | null
          id?: string
          is_franchisee?: boolean
          name?: string | null
          person_type?: string
          referral_code?: string | null
          state_registration?: string | null
          state_registration_indicator?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      sales_orders: {
        Row: {
          attempts: number
          automation_eligible: boolean
          boleto_url: string | null
          created_at: string
          customer_cpf_cnpj: string | null
          customer_name: string | null
          customer_type: string
          id: string
          invoice_checked_at: string | null
          invoice_error: string | null
          invoice_id: string | null
          invoice_number: string | null
          invoice_status: string | null
          invoice_url: string | null
          items: NonNullable<Json>
          needs_refresh: boolean
          next_attempt_at: string | null
          olist_order_id: string
          olist_order_number: string | null
          order_date: string | null
          processing_until: string | null
          receivable_amount: number | null
          receivable_due_date: string | null
          receivable_error: string | null
          receivable_id: string | null
          receivable_status: string | null
          refreshed_at: string | null
          situation: string | null
          total: number | null
          tracking_code: string | null
          updated_at: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          automation_eligible?: boolean
          boleto_url?: string | null
          created_at?: string
          customer_cpf_cnpj?: string | null
          customer_name?: string | null
          customer_type?: string
          id?: string
          invoice_checked_at?: string | null
          invoice_error?: string | null
          invoice_id?: string | null
          invoice_number?: string | null
          invoice_status?: string | null
          invoice_url?: string | null
          items?: NonNullable<Json>
          needs_refresh?: boolean
          next_attempt_at?: string | null
          olist_order_id: string
          olist_order_number?: string | null
          order_date?: string | null
          processing_until?: string | null
          receivable_amount?: number | null
          receivable_due_date?: string | null
          receivable_error?: string | null
          receivable_id?: string | null
          receivable_status?: string | null
          refreshed_at?: string | null
          situation?: string | null
          total?: number | null
          tracking_code?: string | null
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          attempts?: number
          automation_eligible?: boolean
          boleto_url?: string | null
          created_at?: string
          customer_cpf_cnpj?: string | null
          customer_name?: string | null
          customer_type?: string
          id?: string
          invoice_checked_at?: string | null
          invoice_error?: string | null
          invoice_id?: string | null
          invoice_number?: string | null
          invoice_status?: string | null
          invoice_url?: string | null
          items?: NonNullable<Json>
          needs_refresh?: boolean
          next_attempt_at?: string | null
          olist_order_id?: string
          olist_order_number?: string | null
          order_date?: string | null
          processing_until?: string | null
          receivable_amount?: number | null
          receivable_due_date?: string | null
          receivable_error?: string | null
          receivable_id?: string | null
          receivable_status?: string | null
          refreshed_at?: string | null
          situation?: string | null
          total?: number | null
          tracking_code?: string | null
          updated_at?: string
          user_id?: string | null
        }
        Relationships: []
      }
      site_maintenance: {
        Row: {
          enabled: boolean
          ends_at: string | null
          id: boolean
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          enabled?: boolean
          ends_at?: string | null
          id?: boolean
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          enabled?: boolean
          ends_at?: string | null
          id?: boolean
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      stock_checks: {
        Row: {
          cause: string | null
          cause_quantity: number | null
          checked_at: string
          difference: number | null
          olist_product_id: string | null
          olist_reservado: number | null
          olist_saldo: number | null
          reason: string | null
          shopify_available: number | null
          shopify_committed: number | null
          shopify_on_hand: number | null
          shopify_product_id: string | null
          shopify_variant_id: string
          site_reserved: number | null
          sku: string | null
          status: string
          title: string | null
        }
        ComputedFields: never
        Insert: {
          cause?: string | null
          cause_quantity?: number | null
          checked_at?: string
          difference?: number | null
          olist_product_id?: string | null
          olist_reservado?: number | null
          olist_saldo?: number | null
          reason?: string | null
          shopify_available?: number | null
          shopify_committed?: number | null
          shopify_on_hand?: number | null
          shopify_product_id?: string | null
          shopify_variant_id: string
          site_reserved?: number | null
          sku?: string | null
          status: string
          title?: string | null
        }
        Update: {
          cause?: string | null
          cause_quantity?: number | null
          checked_at?: string
          difference?: number | null
          olist_product_id?: string | null
          olist_reservado?: number | null
          olist_saldo?: number | null
          reason?: string | null
          shopify_available?: number | null
          shopify_committed?: number | null
          shopify_on_hand?: number | null
          shopify_product_id?: string | null
          shopify_variant_id?: string
          site_reserved?: number | null
          sku?: string | null
          status?: string
          title?: string | null
        }
        Relationships: []
      }
      stock_corrections: {
        Row: {
          approved_by: string | null
          created_at: string
          done_at: string | null
          id: string
          olist_value: number | null
          origin: string
          reason: string | null
          shopify_variant_id: string
          sku: string | null
          status: string
          value_after: number
          value_before: number
        }
        ComputedFields: never
        Insert: {
          approved_by?: string | null
          created_at?: string
          done_at?: string | null
          id?: string
          olist_value?: number | null
          origin: string
          reason?: string | null
          shopify_variant_id: string
          sku?: string | null
          status: string
          value_after: number
          value_before: number
        }
        Update: {
          approved_by?: string | null
          created_at?: string
          done_at?: string | null
          id?: string
          olist_value?: number | null
          origin?: string
          reason?: string | null
          shopify_variant_id?: string
          sku?: string | null
          status?: string
          value_after?: number
          value_before?: number
        }
        Relationships: []
      }
      stock_settings: {
        Row: {
          balance_field: string | null
          cancel_twins_enabled: boolean
          cancel_twins_enabled_at: string | null
          fix_enabled: boolean
          id: boolean
          read_enabled: boolean
          run_lock_until: string | null
          sweep_cursor: string | null
          sweep_finished_at: string | null
          sweep_rounds: number
          sweep_started_at: string | null
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          balance_field?: string | null
          cancel_twins_enabled?: boolean
          cancel_twins_enabled_at?: string | null
          fix_enabled?: boolean
          id?: boolean
          read_enabled?: boolean
          run_lock_until?: string | null
          sweep_cursor?: string | null
          sweep_finished_at?: string | null
          sweep_rounds?: number
          sweep_started_at?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          balance_field?: string | null
          cancel_twins_enabled?: boolean
          cancel_twins_enabled_at?: string | null
          fix_enabled?: boolean
          id?: boolean
          read_enabled?: boolean
          run_lock_until?: string | null
          sweep_cursor?: string | null
          sweep_finished_at?: string | null
          sweep_rounds?: number
          sweep_started_at?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      subscriber_category_margins: {
        Row: {
          category_id: string
          created_at: string
          percent: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          category_id: string
          created_at?: string
          percent: number
          updated_at?: string
        }
        Update: {
          category_id?: string
          created_at?: string
          percent?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "subscriber_category_margins_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: true
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
        ]
      }
      subscriber_prices: {
        Row: {
          created_at: string
          id: string
          previous_price: number | null
          price_changed_at: string | null
          price_origin: string
          shopify_product_id: string
          shopify_variant_id: string
          subscriber_price: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          previous_price?: number | null
          price_changed_at?: string | null
          price_origin?: string
          shopify_product_id: string
          shopify_variant_id: string
          subscriber_price: number
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          previous_price?: number | null
          price_changed_at?: string | null
          price_origin?: string
          shopify_product_id?: string
          shopify_variant_id?: string
          subscriber_price?: number
          updated_at?: string
        }
        Relationships: []
      }
      subscribers: {
        Row: {
          created_at: string
          current_period_end: string | null
          current_period_start: string | null
          id: string
          status: string
          stripe_customer_id: string | null
          stripe_subscription_id: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          current_period_end?: string | null
          current_period_start?: string | null
          id?: string
          status?: string
          stripe_customer_id?: string | null
          stripe_subscription_id?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          current_period_end?: string | null
          current_period_start?: string | null
          id?: string
          status?: string
          stripe_customer_id?: string | null
          stripe_subscription_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      user_carts: {
        Row: {
          cart_id: string | null
          checkout_url: string | null
          created_at: string
          discount_code: string | null
          has_auto_opened_cart: boolean
          items: NonNullable<Json>
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          cart_id?: string | null
          checkout_url?: string | null
          created_at?: string
          discount_code?: string | null
          has_auto_opened_cart?: boolean
          items?: NonNullable<Json>
          updated_at?: string
          user_id: string
        }
        Update: {
          cart_id?: string | null
          checkout_url?: string | null
          created_at?: string
          discount_code?: string | null
          has_auto_opened_cart?: boolean
          items?: NonNullable<Json>
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      user_roles: {
        Row: {
          created_at: string
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      admin_automation_status: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      admin_retry_olist_issue: {
        Args: { p_id: string; p_issue: string; p_origin?: string }
        Returns: undefined
      }
      admin_sales_fiscal_health: {
        Args: { p_grace_minutes?: number; p_since?: string }
        Returns: Json
      }
      claim_olist_api_call: { Args: { p_limit: number }; Returns: number }
      claim_olist_franchise_checkout: {
        Args: { p_session_id: string }
        Returns: boolean
      }
      claim_olist_invoice_processing: {
        Args: { p_session_id: string }
        Returns: boolean
      }
      claim_olist_oauth_refresh: {
        Args: { p_seconds: number }
        Returns: boolean
      }
      claim_olist_plan_push: {
        Args: { p_include_pending: boolean; p_limit: number }
        Returns: {
          approved_by: string | null
          attempts: number
          claimed_from: string | null
          created_at: string
          done_at: string | null
          expected_olist_price: number | null
          expected_site_price: number | null
          had_exception_before: boolean | null
          id: string
          next_attempt_at: string | null
          olist_full_before: number | null
          olist_price_after: number | null
          olist_price_before: number | null
          olist_product_id: string | null
          origin: string
          plan_price: number | null
          reason: string | null
          shopify_product_id: string | null
          shopify_variant_id: string
          sku: string | null
          status: string
        }[]
        SetofOptions: {
          from: "*"
          to: "olist_plan_push"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_olist_price_push: {
        Args: { p_include_pending: boolean; p_limit: number }
        Returns: {
          approved_by: string | null
          attempts: number
          claimed_from: string | null
          created_at: string
          done_at: string | null
          expected_olist_price: number | null
          expected_site_price: number | null
          id: string
          next_attempt_at: string | null
          olist_price_after: number | null
          olist_price_before: number | null
          olist_product_id: string | null
          origin: string
          reason: string | null
          shopify_product_id: string | null
          shopify_variant_id: string
          site_price: number | null
          sku: string | null
          status: string
        }[]
        SetofOptions: {
          from: "*"
          to: "olist_price_push"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_payment_actions: {
        Args: { p_limit?: number }
        Returns: {
          action_type: string
          attempts: number
          created_at: string
          id: string
          locked_at: string | null
          next_attempt_at: string | null
          payment_id: string
          processed_at: string | null
          processing_error: string | null
          status: string
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "payment_actions"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_payment_events: {
        Args: { p_limit?: number }
        Returns: {
          attempts: number
          event_type: string
          id: string
          locked_at: string | null
          next_attempt_at: string | null
          payload: NonNullable<Json>
          processed_at: string | null
          processing_error: string | null
          provider: string
          provider_event_id: string
          provider_payment_id: string | null
          received_at: string
          status: string
        }[]
        SetofOptions: {
          from: "*"
          to: "payment_events"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_sales_order: { Args: { p_id: string }; Returns: boolean }
      claim_stock_audit_run: { Args: { p_seconds: number }; Returns: boolean }
      consume_checkout_rate_limit: {
        Args: {
          p_key_hash: string
          p_limit?: number
          p_window_seconds?: number
        }
        Returns: number
      }
      consume_olist_oauth_state: { Args: { p_hash: string }; Returns: string }
      create_payment_attempt: {
        Args: {
          p_amount: number
          p_checkout_session_id: string
          p_due_date?: string
          p_method: string
          p_provider: string
        }
        Returns: {
          amount: number
          attempt_number: number
          checkout_session_id: string
          confirmed_at: string | null
          created_at: string
          due_date: string | null
          external_reference: string
          id: string
          is_active: boolean
          method: string
          pix_expires_at: string | null
          provider: string
          provider_customer_id: string | null
          provider_deleted_at: string | null
          provider_expires_at: string | null
          provider_payment_id: string | null
          provider_payment_url: string | null
          raw_status: string | null
          received_at: string | null
          status: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "payments"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      enqueue_olist_plan_push: {
        Args: {
          p_approved_by?: string
          p_expected_olist?: number
          p_expected_site?: number
          p_origin: string
          p_plan_price: number
          p_product: string
          p_sku: string
          p_status: string
          p_variant: string
        }
        Returns: string
      }
      enqueue_olist_price_push: {
        Args: {
          p_approved_by?: string
          p_expected_olist?: number
          p_expected_site?: number
          p_origin: string
          p_product: string
          p_site_price: number
          p_sku: string
          p_status: string
          p_variant: string
        }
        Returns: string
      }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      invoke_olist_cost_watch: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      invoke_olist_price_push: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      invoke_payment_reconciliation: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      invoke_stock_audit: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      is_cpf_available: { Args: { _cpf: string }; Returns: boolean }
      is_franchisee: { Args: { _user_id: string }; Returns: boolean }
      is_tax_id_available: { Args: { _tax_id: string }; Returns: boolean }
      is_valid_cnpj: { Args: { value: string }; Returns: boolean }
      is_valid_cpf: { Args: { value: string }; Returns: boolean }
      next_olist_price_audit_products: {
        Args: { p_limit: number }
        Returns: {
          checked_at: string
          shopify_product_id: string
        }[]
      }
      olist_issue_needs_action: {
        Args: { p_message: string }
        Returns: boolean
      }
      publish_olist_catalog: { Args: { p_run: string }; Returns: undefined }
      record_franchise_price_block: {
        Args: {
          p_catalog_price: number
          p_product_id: string
          p_reason: string
          p_sku: string
          p_title: string
          p_variant_id: string
        }
        Returns: string
      }
      report_olist_api_block: {
        Args: { p_seconds: number }
        Returns: undefined
      }
      save_customer_address: {
        Args: {
          p_address: Json
          p_address_id?: string
          p_default_billing?: boolean
          p_default_shipping?: boolean
          p_user_id: string
        }
        Returns: {
          address1: string
          address2: string | null
          city: string
          country_code: string
          created_at: string
          id: string
          is_default_billing: boolean
          is_default_shipping: boolean
          label: string
          neighborhood: string
          number: string
          postal_code: string
          province_code: string
          recipient_name: string
          updated_at: string
          user_id: string
        }
        SetofOptions: {
          from: "*"
          to: "customer_addresses"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      save_variant_values: {
        Args: {
          p_before?: Json
          p_catalog?: string
          p_checked?: string
          p_origin: string
          p_product: string
          p_sku: string
          p_values: Json
          p_variant: string
          p_weight?: number
        }
        Returns: undefined
      }
      start_stock_sweep: { Args: Record<PropertyKey, never>; Returns: string }
      validate_referral_code: { Args: { _code: string }; Returns: boolean }
    }
    Enums: {
      app_role: "admin" | "user"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      app_role: ["admin", "user"],
    },
  },
} as const
