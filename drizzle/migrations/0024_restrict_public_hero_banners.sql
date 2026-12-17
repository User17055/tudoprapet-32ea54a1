DROP POLICY IF EXISTS "Anyone can view active banners" ON public.hero_banners;
DROP POLICY IF EXISTS "Admins manage banners" ON public.hero_banners;

CREATE POLICY "Anyone can view active banners" ON public.hero_banners
  FOR SELECT TO anon
  USING (active = true);

CREATE POLICY "Authenticated users view banners" ON public.hero_banners
  FOR SELECT TO authenticated
  USING (active = true OR (select public.has_role((select auth.uid()), 'admin')));

CREATE POLICY "Admins insert banners" ON public.hero_banners
  FOR INSERT TO authenticated
  WITH CHECK ((select public.has_role((select auth.uid()), 'admin')));

CREATE POLICY "Admins update banners" ON public.hero_banners
  FOR UPDATE TO authenticated
  USING ((select public.has_role((select auth.uid()), 'admin')))
  WITH CHECK ((select public.has_role((select auth.uid()), 'admin')));

CREATE POLICY "Admins delete banners" ON public.hero_banners
  FOR DELETE TO authenticated
  USING ((select public.has_role((select auth.uid()), 'admin')));