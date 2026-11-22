CREATE TABLE public.recipes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid DEFAULT auth.uid(),
  source_url text NOT NULL,
  platform text NOT NULL DEFAULT 'instagram',
  title text NOT NULL,
  thumbnail_url text,
  cuisine text[] NOT NULL DEFAULT '{}',
  meal_type text[] NOT NULL DEFAULT '{}',
  prep_time_minutes integer,
  difficulty text,
  equipment text[] NOT NULL DEFAULT '{}',
  dietary_tags text[] NOT NULL DEFAULT '{}',
  instructions jsonb NOT NULL DEFAULT '[]'::jsonb,
  flavor_profile text,
  raw_text text,
  sync_status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.recipes TO authenticated;
GRANT ALL ON public.recipes TO service_role;
ALTER TABLE public.recipes ENABLE ROW LEVEL SECURITY;
CREATE POLICY "read own or sample" ON public.recipes FOR SELECT TO authenticated USING (user_id = auth.uid() OR user_id IS NULL);
CREATE POLICY "insert own" ON public.recipes FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());
CREATE POLICY "update own" ON public.recipes FOR UPDATE TO authenticated USING (user_id = auth.uid());
CREATE POLICY "delete own" ON public.recipes FOR DELETE TO authenticated USING (user_id = auth.uid());

CREATE TABLE public.recipe_ingredients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipe_id uuid NOT NULL REFERENCES public.recipes(id) ON DELETE CASCADE,
  canonical_name text NOT NULL,
  display_text text NOT NULL,
  category text
);
CREATE INDEX ON public.recipe_ingredients(recipe_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.recipe_ingredients TO authenticated;
GRANT ALL ON public.recipe_ingredients TO service_role;
ALTER TABLE public.recipe_ingredients ENABLE ROW LEVEL SECURITY;
CREATE POLICY "read ingredients" ON public.recipe_ingredients FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.recipes r WHERE r.id = recipe_id AND (r.user_id = auth.uid() OR r.user_id IS NULL)));
CREATE POLICY "write own ingredients" ON public.recipe_ingredients FOR ALL TO authenticated USING (EXISTS (SELECT 1 FROM public.recipes r WHERE r.id = recipe_id AND r.user_id = auth.uid())) WITH CHECK (EXISTS (SELECT 1 FROM public.recipes r WHERE r.id = recipe_id AND r.user_id = auth.uid()));

INSERT INTO public.recipes (id,user_id,source_url,platform,title,thumbnail_url,cuisine,meal_type,prep_time_minutes,difficulty,equipment,dietary_tags,instructions,flavor_profile,sync_status) VALUES
('11111111-1111-1111-1111-111111111111',NULL,'https://www.youtube.com/shorts/teriyaki','youtube','Japanese Chicken Teriyaki','https://images.unsplash.com/photo-1609183480237-ccbb2d7c5772?w=800&q=80',ARRAY['Japanese'],ARRAY['Dinner'],25,'Easy',ARRAY['Skillet'],ARRAY['Dairy-free'],'["Pat chicken thighs dry and season lightly with salt.","Sear skin-side down in a hot skillet for 6–7 minutes until golden.","Flip and cook 4 more minutes.","Whisk soy sauce, mirin, sake and sugar; pour into the pan.","Simmer, spooning sauce over the chicken until glossy and thick.","Slice and serve over rice with sesame seeds and scallions."]','Sweet & savory','synced'),
('22222222-2222-2222-2222-222222222222',NULL,'https://www.instagram.com/reel/chilioilnoodles','instagram','Spicy Chili Oil Noodles','https://images.unsplash.com/photo-1569718212165-3a8278d5f624?w=800&q=80',ARRAY['Chinese'],ARRAY['Lunch','Dinner'],15,'Easy',ARRAY['Pot'],ARRAY['Vegetarian'],'["Boil noodles according to package; reserve a splash of water.","In a bowl add garlic, chili flakes, sesame seeds and scallion whites.","Heat oil until shimmering and pour over the aromatics.","Stir in soy sauce, black vinegar and a pinch of sugar.","Toss noodles in the sauce with a little noodle water.","Top with scallion greens."]','Spicy & numbing','synced'),
('33333333-3333-3333-3333-333333333333',NULL,'https://www.pinterest.com/pin/paneertikkabowl','pinterest','Paneer Tikka Bowl','https://images.unsplash.com/photo-1631452180519-c014fe946bc7?w=800&q=80',ARRAY['Indian'],ARRAY['Lunch'],35,'Medium',ARRAY['Oven','Sheet pan'],ARRAY['Vegetarian','Gluten-free'],'["Mix yogurt, ginger-garlic paste, tikka masala, chili and lemon.","Coat paneer cubes, peppers and onion; marinate 15 minutes.","Roast at 220°C for 15–18 minutes until charred at the edges.","Cook basmati rice and make a quick mint-yogurt sauce.","Assemble bowls with rice, tikka, cucumber and sauce."]','Smoky & tangy','synced'),
('44444444-4444-4444-4444-444444444444',NULL,'https://www.youtube.com/shorts/matchatiramisu','youtube','Matcha Tiramisu','https://images.unsplash.com/photo-1571877227200-a0d98ea607e9?w=800&q=80',ARRAY['Japanese','Italian'],ARRAY['Dessert'],30,'Medium',ARRAY['Mixer','Dish'],ARRAY['Vegetarian'],'["Whisk matcha with hot water and cool to make the soaking liquid.","Beat egg yolks with sugar until pale, then fold in mascarpone.","Whip cream to soft peaks and fold into the mascarpone mix.","Dip ladyfingers briefly in matcha and layer in a dish.","Alternate with cream; finish with a cream layer.","Chill at least 4 hours and dust with matcha before serving."]','Earthy & creamy','synced');

INSERT INTO public.recipe_ingredients (recipe_id,canonical_name,display_text,category) VALUES
('11111111-1111-1111-1111-111111111111','chicken','500g boneless chicken thighs','Protein'),
('11111111-1111-1111-1111-111111111111','soy sauce','3 tbsp soy sauce','Pantry'),
('11111111-1111-1111-1111-111111111111','mirin','2 tbsp mirin','Pantry'),
('11111111-1111-1111-1111-111111111111','sake','1 tbsp sake','Pantry'),
('11111111-1111-1111-1111-111111111111','sugar','1 tbsp sugar','Pantry'),
('11111111-1111-1111-1111-111111111111','rice','2 cups steamed rice','Grain'),
('22222222-2222-2222-2222-222222222222','noodles','200g wheat noodles','Grain'),
('22222222-2222-2222-2222-222222222222','garlic','4 cloves garlic, minced','Produce'),
('22222222-2222-2222-2222-222222222222','chili flakes','2 tbsp chili flakes','Spice'),
('22222222-2222-2222-2222-222222222222','scallion','2 scallions, sliced','Produce'),
('22222222-2222-2222-2222-222222222222','soy sauce','2 tbsp soy sauce','Pantry'),
('22222222-2222-2222-2222-222222222222','black vinegar','1 tbsp black vinegar','Pantry'),
('33333333-3333-3333-3333-333333333333','paneer','250g paneer, cubed','Protein'),
('33333333-3333-3333-3333-333333333333','yogurt','1/2 cup thick yogurt','Dairy'),
('33333333-3333-3333-3333-333333333333','bell pepper','1 bell pepper, chunked','Produce'),
('33333333-3333-3333-3333-333333333333','onion','1 red onion','Produce'),
('33333333-3333-3333-3333-333333333333','tikka masala','2 tsp tikka masala','Spice'),
('33333333-3333-3333-3333-333333333333','rice','1 cup basmati rice','Grain'),
('44444444-4444-4444-4444-444444444444','matcha','2 tbsp matcha powder','Pantry'),
('44444444-4444-4444-4444-444444444444','mascarpone','250g mascarpone','Dairy'),
('44444444-4444-4444-4444-444444444444','ladyfingers','20 ladyfingers','Bakery'),
('44444444-4444-4444-4444-444444444444','egg','3 egg yolks','Protein'),
('44444444-4444-4444-4444-444444444444','cream','200ml heavy cream','Dairy');