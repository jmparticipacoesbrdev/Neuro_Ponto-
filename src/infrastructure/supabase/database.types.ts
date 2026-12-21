
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "graphql_public": {
          Tables: {
            [_ in never]: never
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "graphql":
{ Args: { "extensions"?: Json,"operationName"?: string,"query"?: string,"variables"?: Json }; Returns: Json
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        },"public": {
          Tables: {
            "biometric_consents": {
                  Row: {
                    "company_id": string,"employee_id": string,"granted_at": string,"granted_by_user_id": string | null,"granted_ip": unknown,"granted_user_agent": string | null,"id": string,"organization_id": string,"revocation_reason": string | null,"revoked_at": string | null,"revoked_by_user_id": string | null,"status": string,"term_text_hash": string,"term_version": string
                  }
                  ComputedFields: never
                  Insert: {
                    "company_id": string,"employee_id": string,"granted_at"?: string,"granted_by_user_id"?: string | null,"granted_ip"?: unknown,"granted_user_agent"?: string | null,"id"?: string,"organization_id": string,"revocation_reason"?: string | null,"revoked_at"?: string | null,"revoked_by_user_id"?: string | null,"status"?: string,"term_text_hash": string,"term_version": string
                  }
                  Update: {
                    "company_id"?: string,"employee_id"?: string,"granted_at"?: string,"granted_by_user_id"?: string | null,"granted_ip"?: unknown,"granted_user_agent"?: string | null,"id"?: string,"organization_id"?: string,"revocation_reason"?: string | null,"revoked_at"?: string | null,"revoked_by_user_id"?: string | null,"status"?: string,"term_text_hash"?: string,"term_version"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "biometric_consents_employee_company_org_fk"
      columns: ["employee_id","company_id","organization_id"]
isOneToOne: false
      referencedRelation: "employees"
      referencedColumns: ["id","company_id","organization_id"]
    }
                  ]
                },"branch_networks": {
                  Row: {
                    "branch_id": string,"cidr": unknown,"company_id": string,"created_at": string,"id": string,"label": string | null,"organization_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "branch_id": string,"cidr": unknown,"company_id": string,"created_at"?: string,"id"?: string,"label"?: string | null,"organization_id": string
                  }
                  Update: {
                    "branch_id"?: string,"cidr"?: unknown,"company_id"?: string,"created_at"?: string,"id"?: string,"label"?: string | null,"organization_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "branch_networks_branch_fk"
      columns: ["branch_id","company_id","organization_id"]
isOneToOne: false
      referencedRelation: "branches"
      referencedColumns: ["id","company_id","organization_id"]
    }
                  ]
                },"branches": {
                  Row: {
                    "active": boolean,"allowed_punch_channels": (string)[],"company_id": string,"created_at": string,"geofence_mode": string,"geofence_radius_meters": number | null,"id": string,"latitude": number | null,"longitude": number | null,"name": string,"organization_id": string,"punch_verification_methods": (string)[],"timezone": string
                  }
                  ComputedFields: never
                  Insert: {
                    "active"?: boolean,"allowed_punch_channels"?: (string)[],"company_id": string,"created_at"?: string,"geofence_mode"?: string,"geofence_radius_meters"?: number | null,"id"?: string,"latitude"?: number | null,"longitude"?: number | null,"name": string,"organization_id": string,"punch_verification_methods"?: (string)[],"timezone"?: string
                  }
                  Update: {
                    "active"?: boolean,"allowed_punch_channels"?: (string)[],"company_id"?: string,"created_at"?: string,"geofence_mode"?: string,"geofence_radius_meters"?: number | null,"id"?: string,"latitude"?: number | null,"longitude"?: number | null,"name"?: string,"organization_id"?: string,"punch_verification_methods"?: (string)[],"timezone"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "branches_company_org_fk"
      columns: ["company_id","organization_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id","organization_id"]
    }
                  ]
                },"companies": {
                  Row: {
                    "active": boolean,"cnpj": string,"created_at": string,"id": string,"legal_name": string,"organization_id": string,"time_bank_policy": string,"trade_name": string
                  }
                  ComputedFields: never
                  Insert: {
                    "active"?: boolean,"cnpj": string,"created_at"?: string,"id"?: string,"legal_name": string,"organization_id": string,"time_bank_policy"?: string,"trade_name": string
                  }
                  Update: {
                    "active"?: boolean,"cnpj"?: string,"created_at"?: string,"id"?: string,"legal_name"?: string,"organization_id"?: string,"time_bank_policy"?: string,"trade_name"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "companies_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"company_nsr_counters": {
                  Row: {
                    "company_id": string,"last_nsr": number,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "company_id": string,"last_nsr"?: number,"updated_at"?: string
                  }
                  Update: {
                    "company_id"?: string,"last_nsr"?: number,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "company_nsr_counters_company_id_fkey"
      columns: ["company_id"]
isOneToOne: true
      referencedRelation: "companies"
      referencedColumns: ["id"]
    }
                  ]
                },"employee_biometric_templates": {
                  Row: {
                    "company_id": string,"consent_id": string,"created_at": string,"embedding_auth_tag": string,"embedding_ciphertext": string,"embedding_dim": number,"embedding_iv": string,"employee_id": string,"id": string,"model_version": string,"organization_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "company_id": string,"consent_id": string,"created_at"?: string,"embedding_auth_tag": string,"embedding_ciphertext": string,"embedding_dim": number,"embedding_iv": string,"employee_id": string,"id"?: string,"model_version": string,"organization_id": string,"updated_at"?: string
                  }
                  Update: {
                    "company_id"?: string,"consent_id"?: string,"created_at"?: string,"embedding_auth_tag"?: string,"embedding_ciphertext"?: string,"embedding_dim"?: number,"embedding_iv"?: string,"employee_id"?: string,"id"?: string,"model_version"?: string,"organization_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "employee_biometric_templates_consent_id_fkey"
      columns: ["consent_id"]
isOneToOne: false
      referencedRelation: "biometric_consents"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "employee_biometric_templates_emp_fk"
      columns: ["employee_id","company_id","organization_id"]
isOneToOne: false
      referencedRelation: "employees"
      referencedColumns: ["id","company_id","organization_id"]
    }
                  ]
                },"employee_invitations": {
                  Row: {
                    "claimed_at": string | null,"claimed_by_user_id": string | null,"company_id": string,"created_at": string,"created_by_user_id": string,"employee_id": string,"expires_at": string,"id": string,"organization_id": string,"revoked_at": string | null,"token_hash": string
                  }
                  ComputedFields: never
                  Insert: {
                    "claimed_at"?: string | null,"claimed_by_user_id"?: string | null,"company_id": string,"created_at"?: string,"created_by_user_id": string,"employee_id": string,"expires_at": string,"id"?: string,"organization_id": string,"revoked_at"?: string | null,"token_hash": string
                  }
                  Update: {
                    "claimed_at"?: string | null,"claimed_by_user_id"?: string | null,"company_id"?: string,"created_at"?: string,"created_by_user_id"?: string,"employee_id"?: string,"expires_at"?: string,"id"?: string,"organization_id"?: string,"revoked_at"?: string | null,"token_hash"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "employee_invitations_employee_company_org_fk"
      columns: ["employee_id","company_id","organization_id"]
isOneToOne: false
      referencedRelation: "employees"
      referencedColumns: ["id","company_id","organization_id"]
    }
                  ]
                },"employee_totem_pins": {
                  Row: {
                    "company_id": string,"employee_id": string,"organization_id": string,"pin_hash": string,"updated_at": string,"updated_by_user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "company_id": string,"employee_id": string,"organization_id": string,"pin_hash": string,"updated_at"?: string,"updated_by_user_id": string
                  }
                  Update: {
                    "company_id"?: string,"employee_id"?: string,"organization_id"?: string,"pin_hash"?: string,"updated_at"?: string,"updated_by_user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "employee_totem_pins_emp_fk"
      columns: ["employee_id","company_id","organization_id"]
isOneToOne: false
      referencedRelation: "employees"
      referencedColumns: ["id","company_id","organization_id"]
    }
                  ]
                },"employees": {
                  Row: {
                    "active": boolean,"admission_date": string,"branch_id": string,"company_id": string,"cpf": string,"created_at": string,"esocial_registration": string | null,"full_name": string,"geofence_mode_override": string | null,"id": string,"organization_id": string,"pis_nis": string | null,"punch_verification_methods_override": (string)[] | null,"terminated_at": string | null,"user_id": string | null,"work_schedule_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "active"?: boolean,"admission_date": string,"branch_id": string,"company_id": string,"cpf": string,"created_at"?: string,"esocial_registration"?: string | null,"full_name": string,"geofence_mode_override"?: string | null,"id"?: string,"organization_id": string,"pis_nis"?: string | null,"punch_verification_methods_override"?: (string)[] | null,"terminated_at"?: string | null,"user_id"?: string | null,"work_schedule_id": string
                  }
                  Update: {
                    "active"?: boolean,"admission_date"?: string,"branch_id"?: string,"company_id"?: string,"cpf"?: string,"created_at"?: string,"esocial_registration"?: string | null,"full_name"?: string,"geofence_mode_override"?: string | null,"id"?: string,"organization_id"?: string,"pis_nis"?: string | null,"punch_verification_methods_override"?: (string)[] | null,"terminated_at"?: string | null,"user_id"?: string | null,"work_schedule_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "employees_branch_company_org_fk"
      columns: ["branch_id","company_id","organization_id"]
isOneToOne: false
      referencedRelation: "branches"
      referencedColumns: ["id","company_id","organization_id"]
    },{
      foreignKeyName: "employees_company_org_fk"
      columns: ["company_id","organization_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id","organization_id"]
    },{
      foreignKeyName: "employees_schedule_org_fk"
      columns: ["work_schedule_id","organization_id"]
isOneToOne: false
      referencedRelation: "work_schedules"
      referencedColumns: ["id","organization_id"]
    }
                  ]
                },"fiscal_export_logs": {
                  Row: {
                    "certificate_sha256": string | null,"company_cnpj": string | null,"company_id": string,"developer_id": string | null,"export_type": string,"exported_at": string,"exported_by_user_id": string,"file_sha256": string,"filename": string | null,"id": string,"layout_version": string | null,"organization_id": string,"period_end": string,"period_start": string,"record_count": number,"rep_inpi": string | null,"signature_sha256": string | null,"source_revision": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "certificate_sha256"?: string | null,"company_cnpj"?: string | null,"company_id": string,"developer_id"?: string | null,"export_type": string,"exported_at"?: string,"exported_by_user_id": string,"file_sha256": string,"filename"?: string | null,"id"?: string,"layout_version"?: string | null,"organization_id": string,"period_end": string,"period_start": string,"record_count": number,"rep_inpi"?: string | null,"signature_sha256"?: string | null,"source_revision"?: string | null
                  }
                  Update: {
                    "certificate_sha256"?: string | null,"company_cnpj"?: string | null,"company_id"?: string,"developer_id"?: string | null,"export_type"?: string,"exported_at"?: string,"exported_by_user_id"?: string,"file_sha256"?: string,"filename"?: string | null,"id"?: string,"layout_version"?: string | null,"organization_id"?: string,"period_end"?: string,"period_start"?: string,"record_count"?: number,"rep_inpi"?: string | null,"signature_sha256"?: string | null,"source_revision"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "fiscal_export_logs_company_org_fk"
      columns: ["company_id","organization_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id","organization_id"]
    }
                  ]
                },"holidays": {
                  Row: {
                    "branch_id": string | null,"created_at": string,"holiday_date": string,"id": string,"name": string,"organization_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "branch_id"?: string | null,"created_at"?: string,"holiday_date": string,"id"?: string,"name": string,"organization_id": string
                  }
                  Update: {
                    "branch_id"?: string | null,"created_at"?: string,"holiday_date"?: string,"id"?: string,"name"?: string,"organization_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "holidays_branch_id_fkey"
      columns: ["branch_id"]
isOneToOne: false
      referencedRelation: "branches"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "holidays_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"kiosk_credential_lockouts": {
                  Row: {
                    "failed_count": number,"locked_until": string | null,"organization_id": string,"scope": string,"subject_id": string,"updated_at": string,"window_started_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "failed_count"?: number,"locked_until"?: string | null,"organization_id": string,"scope": string,"subject_id": string,"updated_at"?: string,"window_started_at"?: string
                  }
                  Update: {
                    "failed_count"?: number,"locked_until"?: string | null,"organization_id"?: string,"scope"?: string,"subject_id"?: string,"updated_at"?: string,"window_started_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "kiosk_credential_lockouts_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"kiosk_unlock_events": {
                  Row: {
                    "failed_count_at_release": number,"id": string,"locked_until_at_release": string | null,"organization_id": string,"reason": string,"released_at": string,"released_by_user_id": string,"scope": string,"subject_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "failed_count_at_release": number,"id"?: string,"locked_until_at_release"?: string | null,"organization_id": string,"reason": string,"released_at"?: string,"released_by_user_id": string,"scope": string,"subject_id": string
                  }
                  Update: {
                    "failed_count_at_release"?: number,"id"?: string,"locked_until_at_release"?: string | null,"organization_id"?: string,"reason"?: string,"released_at"?: string,"released_by_user_id"?: string,"scope"?: string,"subject_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "kiosk_unlock_events_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"monthly_timesheets": {
                  Row: {
                    "closed_at": string,"closed_by_user_id": string,"company_id": string,"employee_id": string,"id": string,"organization_id": string,"period_end": string,"period_start": string,"reference_month": string,"signature_hash": string | null,"signature_ip": unknown,"signature_user_agent": string | null,"signed_at": string | null,"signed_by_user_id": string | null,"snapshot_json": NonNullable<Json>,"status": string,"time_bank_policy_applied": string,"timesheet_hash": string,"totals_json": NonNullable<Json>
                  }
                  ComputedFields: never
                  Insert: {
                    "closed_at"?: string,"closed_by_user_id": string,"company_id": string,"employee_id": string,"id"?: string,"organization_id": string,"period_end": string,"period_start": string,"reference_month": string,"signature_hash"?: string | null,"signature_ip"?: unknown,"signature_user_agent"?: string | null,"signed_at"?: string | null,"signed_by_user_id"?: string | null,"snapshot_json": NonNullable<Json>,"status"?: string,"time_bank_policy_applied": string,"timesheet_hash": string,"totals_json": NonNullable<Json>
                  }
                  Update: {
                    "closed_at"?: string,"closed_by_user_id"?: string,"company_id"?: string,"employee_id"?: string,"id"?: string,"organization_id"?: string,"period_end"?: string,"period_start"?: string,"reference_month"?: string,"signature_hash"?: string | null,"signature_ip"?: unknown,"signature_user_agent"?: string | null,"signed_at"?: string | null,"signed_by_user_id"?: string | null,"snapshot_json"?: NonNullable<Json>,"status"?: string,"time_bank_policy_applied"?: string,"timesheet_hash"?: string,"totals_json"?: NonNullable<Json>
                  }
                  Relationships: [
                    {
      foreignKeyName: "monthly_timesheets_employee_company_org_fk"
      columns: ["employee_id","company_id","organization_id"]
isOneToOne: false
      referencedRelation: "employees"
      referencedColumns: ["id","company_id","organization_id"]
    }
                  ]
                },"notice_acknowledgments": {
                  Row: {
                    "acknowledged_at": string,"acknowledged_by_user_id": string,"acknowledged_ip": unknown,"acknowledged_user_agent": string | null,"company_id": string,"employee_id": string,"id": string,"notice_id": string,"organization_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "acknowledged_at"?: string,"acknowledged_by_user_id": string,"acknowledged_ip"?: unknown,"acknowledged_user_agent"?: string | null,"company_id": string,"employee_id": string,"id"?: string,"notice_id": string,"organization_id": string
                  }
                  Update: {
                    "acknowledged_at"?: string,"acknowledged_by_user_id"?: string,"acknowledged_ip"?: unknown,"acknowledged_user_agent"?: string | null,"company_id"?: string,"employee_id"?: string,"id"?: string,"notice_id"?: string,"organization_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "notice_acknowledgments_emp_fk"
      columns: ["employee_id","company_id","organization_id"]
isOneToOne: false
      referencedRelation: "employees"
      referencedColumns: ["id","company_id","organization_id"]
    },{
      foreignKeyName: "notice_acknowledgments_notice_fk"
      columns: ["notice_id"]
isOneToOne: false
      referencedRelation: "notices"
      referencedColumns: ["id"]
    }
                  ]
                },"notices": {
                  Row: {
                    "active": boolean,"archived_at": string | null,"archived_by_user_id": string | null,"body": string,"branch_id": string | null,"company_id": string | null,"created_by_user_id": string,"expires_at": string | null,"id": string,"organization_id": string,"priority": string,"published_at": string,"requires_ack": boolean,"title": string
                  }
                  ComputedFields: never
                  Insert: {
                    "active"?: boolean,"archived_at"?: string | null,"archived_by_user_id"?: string | null,"body": string,"branch_id"?: string | null,"company_id"?: string | null,"created_by_user_id": string,"expires_at"?: string | null,"id"?: string,"organization_id": string,"priority"?: string,"published_at"?: string,"requires_ack"?: boolean,"title": string
                  }
                  Update: {
                    "active"?: boolean,"archived_at"?: string | null,"archived_by_user_id"?: string | null,"body"?: string,"branch_id"?: string | null,"company_id"?: string | null,"created_by_user_id"?: string,"expires_at"?: string | null,"id"?: string,"organization_id"?: string,"priority"?: string,"published_at"?: string,"requires_ack"?: boolean,"title"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "notices_branch_company_org_fk"
      columns: ["branch_id","company_id","organization_id"]
isOneToOne: false
      referencedRelation: "branches"
      referencedColumns: ["id","company_id","organization_id"]
    },{
      foreignKeyName: "notices_company_org_fk"
      columns: ["company_id","organization_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id","organization_id"]
    },{
      foreignKeyName: "notices_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"on_call_shifts": {
                  Row: {
                    "company_id": string,"created_at": string,"created_by_user_id": string,"employee_id": string,"ends_at": string,"id": string,"note": string | null,"organization_id": string,"starts_at": string,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "company_id": string,"created_at"?: string,"created_by_user_id": string,"employee_id": string,"ends_at": string,"id"?: string,"note"?: string | null,"organization_id": string,"starts_at": string,"status"?: string
                  }
                  Update: {
                    "company_id"?: string,"created_at"?: string,"created_by_user_id"?: string,"employee_id"?: string,"ends_at"?: string,"id"?: string,"note"?: string | null,"organization_id"?: string,"starts_at"?: string,"status"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "on_call_shifts_employee_company_org_fk"
      columns: ["employee_id","company_id","organization_id"]
isOneToOne: false
      referencedRelation: "employees"
      referencedColumns: ["id","company_id","organization_id"]
    }
                  ]
                },"organization_members": {
                  Row: {
                    "active": boolean,"created_at": string,"id": string,"organization_id": string,"role": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "active"?: boolean,"created_at"?: string,"id"?: string,"organization_id": string,"role": string,"user_id": string
                  }
                  Update: {
                    "active"?: boolean,"created_at"?: string,"id"?: string,"organization_id"?: string,"role"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "organization_members_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"organizations": {
                  Row: {
                    "active": boolean,"created_at": string,"id": string,"name": string,"slug": string
                  }
                  ComputedFields: never
                  Insert: {
                    "active"?: boolean,"created_at"?: string,"id"?: string,"name": string,"slug": string
                  }
                  Update: {
                    "active"?: boolean,"created_at"?: string,"id"?: string,"name"?: string,"slug"?: string
                  }
                  Relationships: [
                    
                  ]
                },"punch_adjustments": {
                  Row: {
                    "absence_category": string | null,"adjustment_type": string,"company_id": string,"employee_id": string,"excused_minutes": number | null,"id": string,"organization_id": string,"reason": string,"requested_at": string,"requested_by_user_id": string,"requested_punch_type": string | null,"requested_punched_at": string | null,"review_note": string | null,"reviewed_at": string | null,"reviewed_by_user_id": string | null,"shift_date": string,"status": string,"target_punch_id": string | null,"time_zone": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "absence_category"?: string | null,"adjustment_type": string,"company_id": string,"employee_id": string,"excused_minutes"?: number | null,"id"?: string,"organization_id": string,"reason": string,"requested_at"?: string,"requested_by_user_id": string,"requested_punch_type"?: string | null,"requested_punched_at"?: string | null,"review_note"?: string | null,"reviewed_at"?: string | null,"reviewed_by_user_id"?: string | null,"shift_date": string,"status"?: string,"target_punch_id"?: string | null,"time_zone"?: string | null
                  }
                  Update: {
                    "absence_category"?: string | null,"adjustment_type"?: string,"company_id"?: string,"employee_id"?: string,"excused_minutes"?: number | null,"id"?: string,"organization_id"?: string,"reason"?: string,"requested_at"?: string,"requested_by_user_id"?: string,"requested_punch_type"?: string | null,"requested_punched_at"?: string | null,"review_note"?: string | null,"reviewed_at"?: string | null,"reviewed_by_user_id"?: string | null,"shift_date"?: string,"status"?: string,"target_punch_id"?: string | null,"time_zone"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "punch_adjustments_employee_company_org_fk"
      columns: ["employee_id","company_id","organization_id"]
isOneToOne: false
      referencedRelation: "employees"
      referencedColumns: ["id","company_id","organization_id"]
    },{
      foreignKeyName: "punch_adjustments_target_punch_id_fkey"
      columns: ["target_punch_id"]
isOneToOne: false
      referencedRelation: "time_punches"
      referencedColumns: ["id"]
    }
                  ]
                },"punch_rejected_attempts": {
                  Row: {
                    "accuracy_meters": number | null,"attempted_at": string,"branch_id": string,"company_id": string,"distance_meters": number | null,"effective_distance_meters": number | null,"employee_id": string,"geofence_radius_meters": number,"id": string,"latitude": number | null,"longitude": number | null,"organization_id": string,"reason": string,"source": string
                  }
                  ComputedFields: never
                  Insert: {
                    "accuracy_meters"?: number | null,"attempted_at"?: string,"branch_id": string,"company_id": string,"distance_meters"?: number | null,"effective_distance_meters"?: number | null,"employee_id": string,"geofence_radius_meters": number,"id"?: string,"latitude"?: number | null,"longitude"?: number | null,"organization_id": string,"reason": string,"source": string
                  }
                  Update: {
                    "accuracy_meters"?: number | null,"attempted_at"?: string,"branch_id"?: string,"company_id"?: string,"distance_meters"?: number | null,"effective_distance_meters"?: number | null,"employee_id"?: string,"geofence_radius_meters"?: number,"id"?: string,"latitude"?: number | null,"longitude"?: number | null,"organization_id"?: string,"reason"?: string,"source"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "punch_rejected_branch_company_org_fk"
      columns: ["branch_id","company_id","organization_id"]
isOneToOne: false
      referencedRelation: "branches"
      referencedColumns: ["id","company_id","organization_id"]
    },{
      foreignKeyName: "punch_rejected_employee_company_org_fk"
      columns: ["employee_id","company_id","organization_id"]
isOneToOne: false
      referencedRelation: "employees"
      referencedColumns: ["id","company_id","organization_id"]
    }
                  ]
                },"rep_fiscal_records": {
                  Row: {
                    "company_id": string,"details": NonNullable<Json>,"employee_id": string | null,"fiscal_hash": string | null,"id": string,"kind": number,"local_day": string,"nsr": number,"occurred_at": string,"organization_id": string,"previous_hash": string | null,"punch_id": string | null,"reconstructed": boolean,"zone": string
                  }
                  ComputedFields: never
                  Insert: {
                    "company_id": string,"details": NonNullable<Json>,"employee_id"?: string | null,"fiscal_hash"?: string | null,"id"?: string,"kind": number,"local_day": string,"nsr": number,"occurred_at": string,"organization_id": string,"previous_hash"?: string | null,"punch_id"?: string | null,"reconstructed"?: boolean,"zone": string
                  }
                  Update: {
                    "company_id"?: string,"details"?: NonNullable<Json>,"employee_id"?: string | null,"fiscal_hash"?: string | null,"id"?: string,"kind"?: number,"local_day"?: string,"nsr"?: number,"occurred_at"?: string,"organization_id"?: string,"previous_hash"?: string | null,"punch_id"?: string | null,"reconstructed"?: boolean,"zone"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "rep_fiscal_records_company_id_organization_id_fkey"
      columns: ["company_id","organization_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id","organization_id"]
    },{
      foreignKeyName: "rep_fiscal_records_employee_id_company_id_organization_id_fkey"
      columns: ["employee_id","company_id","organization_id"]
isOneToOne: false
      referencedRelation: "employees"
      referencedColumns: ["id","company_id","organization_id"]
    },{
      foreignKeyName: "rep_fiscal_records_punch_id_fkey"
      columns: ["punch_id"]
isOneToOne: true
      referencedRelation: "time_punches"
      referencedColumns: ["id"]
    }
                  ]
                },"rep_registrations": {
                  Row: {
                    "cno": string | null,"company_id": string,"developer_id": string,"enrolled_at": string,"inpi": string,"inpi_document_sha256": string,"organization_id": string,"ptrp_developer_id": string,"registered_by": string,"service_location": string,"verified_from": string,"zone": string
                  }
                  ComputedFields: never
                  Insert: {
                    "cno"?: string | null,"company_id": string,"developer_id": string,"enrolled_at"?: string,"inpi": string,"inpi_document_sha256": string,"organization_id": string,"ptrp_developer_id": string,"registered_by": string,"service_location": string,"verified_from": string,"zone": string
                  }
                  Update: {
                    "cno"?: string | null,"company_id"?: string,"developer_id"?: string,"enrolled_at"?: string,"inpi"?: string,"inpi_document_sha256"?: string,"organization_id"?: string,"ptrp_developer_id"?: string,"registered_by"?: string,"service_location"?: string,"verified_from"?: string,"zone"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "rep_registrations_company_id_organization_id_fkey"
      columns: ["company_id","organization_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id","organization_id"]
    }
                  ]
                },"security_audit_events": {
                  Row: {
                    "actor_user_id": string | null,"company_id": string | null,"event_type": string,"id": string,"metadata": NonNullable<Json>,"occurred_at": string,"organization_id": string,"request_id": string | null,"target_id": string | null,"target_table": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_user_id"?: string | null,"company_id"?: string | null,"event_type": string,"id"?: string,"metadata"?: NonNullable<Json>,"occurred_at"?: string,"organization_id": string,"request_id"?: string | null,"target_id"?: string | null,"target_table": string
                  }
                  Update: {
                    "actor_user_id"?: string | null,"company_id"?: string | null,"event_type"?: string,"id"?: string,"metadata"?: NonNullable<Json>,"occurred_at"?: string,"organization_id"?: string,"request_id"?: string | null,"target_id"?: string | null,"target_table"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "security_audit_events_company_org_fk"
      columns: ["company_id","organization_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id","organization_id"]
    },{
      foreignKeyName: "security_audit_events_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"time_bank_entries": {
                  Row: {
                    "company_id": string,"created_at": string,"created_by_user_id": string,"employee_id": string,"entry_type": string,"expires_at": string | null,"id": string,"minutes": number,"note": string | null,"organization_id": string,"reference_month": string,"timesheet_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "company_id": string,"created_at"?: string,"created_by_user_id": string,"employee_id": string,"entry_type": string,"expires_at"?: string | null,"id"?: string,"minutes": number,"note"?: string | null,"organization_id": string,"reference_month": string,"timesheet_id"?: string | null
                  }
                  Update: {
                    "company_id"?: string,"created_at"?: string,"created_by_user_id"?: string,"employee_id"?: string,"entry_type"?: string,"expires_at"?: string | null,"id"?: string,"minutes"?: number,"note"?: string | null,"organization_id"?: string,"reference_month"?: string,"timesheet_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "time_bank_entries_employee_company_org_fk"
      columns: ["employee_id","company_id","organization_id"]
isOneToOne: false
      referencedRelation: "employees"
      referencedColumns: ["id","company_id","organization_id"]
    },{
      foreignKeyName: "time_bank_entries_timesheet_id_fkey"
      columns: ["timesheet_id"]
isOneToOne: false
      referencedRelation: "monthly_timesheets"
      referencedColumns: ["id"]
    }
                  ]
                },"time_punches": {
                  Row: {
                    "accuracy_meters": number | null,"branch_id": string,"client_recorded_at": string | null,"company_id": string,"created_at": string,"distance_meters": number | null,"employee_id": string,"geofence_mode_applied": string,"geofence_status": string,"id": string,"idempotency_key": string,"integrity_hash": string,"latitude": number | null,"location_verification": string | null,"longitude": number | null,"nsr": number,"organization_id": string,"punch_type": string | null,"punched_at": string,"source": string,"totem_device_id": string | null,"verification_method": string
                  }
                  ComputedFields: never
                  Insert: {
                    "accuracy_meters"?: number | null,"branch_id": string,"client_recorded_at"?: string | null,"company_id": string,"created_at"?: string,"distance_meters"?: number | null,"employee_id": string,"geofence_mode_applied": string,"geofence_status": string,"id"?: string,"idempotency_key": string,"integrity_hash": string,"latitude"?: number | null,"location_verification"?: string | null,"longitude"?: number | null,"nsr": number,"organization_id": string,"punch_type"?: string | null,"punched_at"?: string,"source": string,"totem_device_id"?: string | null,"verification_method"?: string
                  }
                  Update: {
                    "accuracy_meters"?: number | null,"branch_id"?: string,"client_recorded_at"?: string | null,"company_id"?: string,"created_at"?: string,"distance_meters"?: number | null,"employee_id"?: string,"geofence_mode_applied"?: string,"geofence_status"?: string,"id"?: string,"idempotency_key"?: string,"integrity_hash"?: string,"latitude"?: number | null,"location_verification"?: string | null,"longitude"?: number | null,"nsr"?: number,"organization_id"?: string,"punch_type"?: string | null,"punched_at"?: string,"source"?: string,"totem_device_id"?: string | null,"verification_method"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "time_punches_branch_company_org_fk"
      columns: ["branch_id","company_id","organization_id"]
isOneToOne: false
      referencedRelation: "branches"
      referencedColumns: ["id","company_id","organization_id"]
    },{
      foreignKeyName: "time_punches_employee_company_org_fk"
      columns: ["employee_id","company_id","organization_id"]
isOneToOne: false
      referencedRelation: "employees"
      referencedColumns: ["id","company_id","organization_id"]
    },{
      foreignKeyName: "time_punches_totem_device_id_fkey"
      columns: ["totem_device_id"]
isOneToOne: false
      referencedRelation: "totem_devices"
      referencedColumns: ["id"]
    }
                  ]
                },"totem_devices": {
                  Row: {
                    "active": boolean,"branch_id": string,"company_id": string,"created_at": string,"created_by_user_id": string,"device_key_hash": string,"id": string,"last_seen_at": string | null,"name": string,"organization_id": string,"totp_secret_encrypted": string,"totp_step_seconds": number
                  }
                  ComputedFields: never
                  Insert: {
                    "active"?: boolean,"branch_id": string,"company_id": string,"created_at"?: string,"created_by_user_id": string,"device_key_hash": string,"id"?: string,"last_seen_at"?: string | null,"name": string,"organization_id": string,"totp_secret_encrypted": string,"totp_step_seconds"?: number
                  }
                  Update: {
                    "active"?: boolean,"branch_id"?: string,"company_id"?: string,"created_at"?: string,"created_by_user_id"?: string,"device_key_hash"?: string,"id"?: string,"last_seen_at"?: string | null,"name"?: string,"organization_id"?: string,"totp_secret_encrypted"?: string,"totp_step_seconds"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "totem_devices_branch_company_org_fk"
      columns: ["branch_id","company_id","organization_id"]
isOneToOne: false
      referencedRelation: "branches"
      referencedColumns: ["id","company_id","organization_id"]
    },{
      foreignKeyName: "totem_devices_company_org_fk"
      columns: ["company_id","organization_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id","organization_id"]
    }
                  ]
                },"totem_totp_redemptions": {
                  Row: {
                    "employee_id": string,"idempotency_key": string,"redeemed_at": string,"totem_device_id": string,"totp_counter": number
                  }
                  ComputedFields: never
                  Insert: {
                    "employee_id": string,"idempotency_key": string,"redeemed_at"?: string,"totem_device_id": string,"totp_counter": number
                  }
                  Update: {
                    "employee_id"?: string,"idempotency_key"?: string,"redeemed_at"?: string,"totem_device_id"?: string,"totp_counter"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "totem_totp_redemptions_employee_id_fkey"
      columns: ["employee_id"]
isOneToOne: false
      referencedRelation: "employees"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "totem_totp_redemptions_totem_device_id_fkey"
      columns: ["totem_device_id"]
isOneToOne: false
      referencedRelation: "totem_devices"
      referencedColumns: ["id"]
    }
                  ]
                },"vacation_requests": {
                  Row: {
                    "abono_pecuniario_days": number,"abono_requires_employer_consent": boolean,"acquisition_end": string,"acquisition_start": string,"company_id": string,"concession_limit": string,"days_count": number,"employee_id": string,"end_date": string,"entitled_days": number,"id": string,"organization_id": string,"requested_at": string,"requested_by_user_id": string,"review_note": string | null,"reviewed_at": string | null,"reviewed_by_user_id": string | null,"start_date": string,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "abono_pecuniario_days"?: number,"abono_requires_employer_consent"?: boolean,"acquisition_end": string,"acquisition_start": string,"company_id": string,"concession_limit": string,"days_count": number,"employee_id": string,"end_date": string,"entitled_days"?: number,"id"?: string,"organization_id": string,"requested_at"?: string,"requested_by_user_id": string,"review_note"?: string | null,"reviewed_at"?: string | null,"reviewed_by_user_id"?: string | null,"start_date": string,"status"?: string
                  }
                  Update: {
                    "abono_pecuniario_days"?: number,"abono_requires_employer_consent"?: boolean,"acquisition_end"?: string,"acquisition_start"?: string,"company_id"?: string,"concession_limit"?: string,"days_count"?: number,"employee_id"?: string,"end_date"?: string,"entitled_days"?: number,"id"?: string,"organization_id"?: string,"requested_at"?: string,"requested_by_user_id"?: string,"review_note"?: string | null,"reviewed_at"?: string | null,"reviewed_by_user_id"?: string | null,"start_date"?: string,"status"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "vacation_requests_employee_company_org_fk"
      columns: ["employee_id","company_id","organization_id"]
isOneToOne: false
      referencedRelation: "employees"
      referencedColumns: ["id","company_id","organization_id"]
    }
                  ]
                },"work_schedules": {
                  Row: {
                    "active": boolean,"break_minutes": number,"config": NonNullable<Json>,"created_at": string,"daily_expected_minutes": number,"entry_time": string | null,"exit_time": string | null,"id": string,"name": string,"organization_id": string,"schedule_type": string,"tolerance_daily_minutes": number,"tolerance_per_punch_minutes": number
                  }
                  ComputedFields: never
                  Insert: {
                    "active"?: boolean,"break_minutes"?: number,"config"?: NonNullable<Json>,"created_at"?: string,"daily_expected_minutes": number,"entry_time"?: string | null,"exit_time"?: string | null,"id"?: string,"name": string,"organization_id": string,"schedule_type": string,"tolerance_daily_minutes"?: number,"tolerance_per_punch_minutes"?: number
                  }
                  Update: {
                    "active"?: boolean,"break_minutes"?: number,"config"?: NonNullable<Json>,"created_at"?: string,"daily_expected_minutes"?: number,"entry_time"?: string | null,"exit_time"?: string | null,"id"?: string,"name"?: string,"organization_id"?: string,"schedule_type"?: string,"tolerance_daily_minutes"?: number,"tolerance_per_punch_minutes"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "work_schedules_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                }
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "acknowledge_notice":
{ Args: { "p_ip_address"?: unknown,"p_notice_id": string,"p_user_agent"?: string }; Returns: Json
                           },
"archive_notice":
{ Args: { "p_notice_id": string }; Returns: Json
                           },
"audit_fiscal_export":
{ Args: { "p_manifest": string,"p_proof": string }; Returns: string
                           },
"cancel_punch_adjustment":
{ Args: { "p_adjustment_id": string }; Returns: Json
                           },
"cancel_vacation_request":
{ Args: { "p_vacation_id": string }; Returns: Json
                           },
"check_request_session":
{ Args: Record<PropertyKey, never>; Returns: undefined
                           },
"claim_employee_invitation":
{ Args: { "p_cpf": string,"p_token": string }; Returns: Json
                           },
"claim_totem_totp":
{ Args: { "p_employee_id": string,"p_idempotency_key": string,"p_proof": string,"p_totem_device_id": string,"p_totp_counter": number }; Returns: Json
                           },
"close_monthly_timesheet":
{ Args: { "p_employee_id": string,"p_proof": string,"p_reference_month": string,"p_snapshot": string,"p_timesheet_hash": string,"p_totals": string }; Returns: Json
                           },
"closure_revision":
{ Args: { "p_employee_id": string }; Returns: string
                           },
"compute_punch_integrity_hash":
{ Args: { "p_company_id": string,"p_employee_cpf": string,"p_employee_id": string,"p_geofence_status": string,"p_nsr": number,"p_organization_id": string,"p_punch_type": string,"p_punched_at": string }; Returns: string
                           },
"compute_timesheet_signature_hash":
{ Args: { "p_employee_cpf": string,"p_signed_at": string,"p_signed_by_user_id": string,"p_timesheet_hash": string }; Returns: string
                           },
"consume_rate_limit":
{ Args: { "p_bucket": string,"p_proof": string,"p_subject": string }; Returns: Json
                           },
"create_employee_invitation":
{ Args: { "p_employee_id": string,"p_expires_hours"?: number }; Returns: Json
                           },
"create_notice":
{ Args: { "p_body": string,"p_branch_id"?: string,"p_company_id"?: string,"p_expires_at"?: string,"p_organization_id": string,"p_priority"?: string,"p_requires_ack"?: boolean,"p_title": string }; Returns: Json
                           },
"create_totem_device":
{ Args: { "p_branch_id": string,"p_device_key_hash": string,"p_name": string,"p_totp_secret_encrypted": string,"p_totp_step_seconds"?: number }; Returns: Json
                           },
"enroll_biometric_template":
{ Args: { "p_embedding_auth_tag": string,"p_embedding_ciphertext": string,"p_embedding_dim": number,"p_embedding_iv": string,"p_employee_id": string,"p_model_version": string }; Returns: Json
                           },
"fiscal_revision":
{ Args: { "p_company_id": string }; Returns: string
                           },
"get_punch_time_zones":
{ Args: { "p_punch_ids": (string)[] }; Returns: {
              "punch_id": string,"reconstructed": boolean,"zone": string
            }[]
                           },
"grant_biometric_consent":
{ Args: { "p_employee_id"?: string,"p_ip_address"?: unknown,"p_organization_id"?: string,"p_term_text_hash": string,"p_term_version": string,"p_user_agent"?: string }; Returns: Json
                           },
"has_org_role":
{ Args: { "p_org_id": string,"p_roles": (string)[] }; Returns: boolean
                           },
"haversine_distance_meters":
{ Args: { "p_lat1": number,"p_lat2": number,"p_lon1": number,"p_lon2": number }; Returns: number
                           },
"health_ping":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"is_org_member":
{ Args: { "p_org_id": string }; Returns: boolean
                           },
"is_rest_or_holiday_for_employee":
{ Args: { "p_check_date": string,"p_employee_id": string }; Returns: boolean
                           },
"is_valid_cnpj":
{ Args: { "p_cnpj": string }; Returns: boolean
                           },
"is_valid_cpf":
{ Args: { "p_cpf": string }; Returns: boolean
                           },
"list_kiosk_lockouts":
{ Args: { "p_organization_id": string }; Returns: Json
                           },
"list_security_audit_events":
{ Args: { "p_before_id"?: string,"p_before_occurred_at"?: string,"p_event_type"?: string,"p_from"?: string,"p_limit"?: number,"p_organization_id": string,"p_to"?: string }; Returns: Json
                           },
"log_payroll_export":
{ Args: { "p_branch_id": string,"p_byte_size": number,"p_company_id": string,"p_file_sha256": string,"p_format": string,"p_organization_id": string,"p_reference_month": string,"p_row_count": number }; Returns: string
                           },
"log_rejected_punch_attempt":
{ Args: { "p_accuracy_meters"?: number,"p_employee_id"?: string,"p_latitude"?: number,"p_longitude"?: number,"p_organization_id"?: string,"p_source": string }; Returns: string
                           },
"np_kiosk_bump_failure":
{ Args: { "p_max_failures": number,"p_organization_id": string,"p_scope": string,"p_subject_id": string }; Returns: string
                           },
"np_kiosk_is_locked":
{ Args: { "p_scope": string,"p_subject_id": string }; Returns: boolean
                           },
"register_kiosk_credential_failure":
{ Args: { "p_cpf": string,"p_device_id": string,"p_proof": string }; Returns: Json
                           },
"register_punch":
{ Args: { "p_accuracy_meters"?: number,"p_client_ip"?: string,"p_client_recorded_at"?: string,"p_employee_id"?: string,"p_idempotency_key": string,"p_latitude"?: number,"p_longitude"?: number,"p_network_proof"?: string,"p_organization_id"?: string,"p_punch_type"?: string,"p_source": string }; Returns: Json
                           },
"register_totem_punch":
{ Args: { "p_employee_id": string,"p_idempotency_key": string,"p_proof": string,"p_punch_type"?: string,"p_totem_device_id": string,"p_verification_method": string }; Returns: Json
                           },
"release_kiosk_lockout":
{ Args: { "p_organization_id": string,"p_reason": string,"p_scope": string,"p_subject_id": string }; Returns: Json
                           },
"request_punch_adjustment":
{ Args: { "p_absence_category"?: string,"p_adjustment_type": string,"p_employee_id"?: string,"p_excused_minutes"?: number,"p_organization_id"?: string,"p_reason": string,"p_requested_punch_type"?: string,"p_requested_punched_at"?: string,"p_shift_date": string,"p_target_punch_id"?: string }; Returns: Json
                           },
"request_vacation":
{ Args: { "p_abono_pecuniario_days"?: number,"p_acquisition_end": string,"p_acquisition_start": string,"p_employee_id"?: string,"p_end_date": string,"p_entitled_days"?: number,"p_organization_id"?: string,"p_start_date": string }; Returns: Json
                           },
"resolve_kiosk_employee_credentials":
{ Args: { "p_cpf": string,"p_device_id": string,"p_proof": string }; Returns: Json
                           },
"resolve_totem_by_id_for_server":
{ Args: { "p_device_id": string,"p_proof": string }; Returns: Json
                           },
"resolve_totem_device_for_server":
{ Args: { "p_device_key_hash": string,"p_proof": string }; Returns: Json
                           },
"review_punch_adjustment":
{ Args: { "p_adjustment_id": string,"p_decision": string,"p_review_note"?: string }; Returns: Json
                           },
"review_vacation_request":
{ Args: { "p_decision": string,"p_review_note"?: string,"p_vacation_id": string }; Returns: Json
                           },
"revoke_biometric_consent":
{ Args: { "p_employee_id"?: string,"p_organization_id"?: string,"p_reason"?: string }; Returns: Json
                           },
"revoke_totem_device":
{ Args: { "p_device_id": string }; Returns: Json
                           },
"set_employee_totem_pin":
{ Args: { "p_employee_id"?: string,"p_organization_id"?: string,"p_pin_hash": string }; Returns: Json
                           },
"sign_monthly_timesheet":
{ Args: { "p_cpf_confirmation": string,"p_ip_address"?: unknown,"p_timesheet_id": string,"p_user_agent"?: string }; Returns: Json
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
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
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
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
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "graphql_public": {
          Enums: {
            
          }
        },"public": {
          Enums: {
            
          }
        }
} as const
