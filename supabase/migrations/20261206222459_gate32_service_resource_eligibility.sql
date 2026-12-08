-- Explicit branch-specific service-to-treatment-space eligibility. Configure
-- each branch before setting CRADLEHUB_SERVICE_ROOM_ELIGIBILITY_ENABLED=true.
CREATE UNIQUE INDEX IF NOT EXISTS branch_resources_branch_id_id_key
  ON public.branch_resources (branch_id, id);

CREATE TABLE IF NOT EXISTS public.branch_service_resources (
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  service_id uuid NOT NULL REFERENCES public.services(id) ON DELETE CASCADE,
  resource_id uuid NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (branch_id, service_id, resource_id),
  CONSTRAINT branch_service_resources_branch_resource_fkey
    FOREIGN KEY (branch_id, resource_id)
    REFERENCES public.branch_resources (branch_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS branch_service_resources_service_active_idx
  ON public.branch_service_resources (branch_id, service_id, is_active);

ALTER TABLE public.branch_service_resources ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.branch_service_resources FROM anon, authenticated;

COMMENT ON TABLE public.branch_service_resources IS
  'Branch-scoped explicit eligibility of a physical treatment space for a service. Server actions use service-role access after their own role checks.';
