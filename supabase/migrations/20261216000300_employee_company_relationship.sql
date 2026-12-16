-- PostgREST cannot infer employees -> companies via the composite branch FK.
ALTER TABLE public.employees ADD CONSTRAINT employees_company_org_fk
  FOREIGN KEY (company_id, organization_id) REFERENCES public.companies(id, organization_id);
NOTIFY pgrst, 'reload schema';
