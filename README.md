# SyncChef Recipe Vault

Build a clean, warm, appetizing Progressive Web App (PWA) called "SyncChef" that acts as a personal cross-platform recipe vault for videos saved from Instagram Reels, YouTube Shorts, and Pinterest.

Enable Lovable Cloud (database and authentication) for this project.

1. DESIGN & LAYOUT:

- Warm editorial food aesthetic (cream background #FAF9F6, deep charcoal text #1C1917, terracotta accent #D95D39, sage green tags #4A7C59).

- Top navigation bar with: Brand Logo, a prominent "Ask Your Vault" AI Search Bar, a "+ Sync / Import" button, and filter pills (All, Instagram, YouTube, Pinterest).

- Responsive card grid showing saved recipes: Dish Thumbnail, Platform badge, Dish Title, Cuisine tag, Prep Time, and key ingredient pills.

2. DATABASE TABLES:

- Create a `recipes` table with: id, user_id, source_url, platform, title, thumbnail_url, cuisine (array), meal_type (array), prep_time_minutes, difficulty, equipment (array), dietary_tags (array), instructions (json), flavor_profile, raw_text, sync_status, and created_at.

- Create a `recipe_ingredients` table linked to `recipes` with: id, recipe_id, canonical_name (lowercase base ingredient like 'chicken'), display_text (like '400g boneless chicken'), and category.

3. RECIPE VIEW & COOKING MODE:

- Clicking any recipe card opens a clean detail view with:

  - A "Watch Original Video" button linking to the source URL

  - Interactive ingredient checklist

  - Step-by-step instructions with a "Cooking Mode" toggle (enlarges text for easy reading while cooking).

4. SAMPLE DATA:

- Include simple Email/Password login and pre-load 4 sample recipes (Japanese Chicken Teriyaki, Spicy Chili Oil Noodles, Paneer Tikka Bowl, Matcha Tiramisu) so I can test the layout immediately.

This project was built with [Lovable](https://lovable.dev).

## Build with Lovable

Continue developing this project in the [Lovable editor](https://lovable.dev/projects/870f6e7b-dbdb-46cf-bb3a-2cb25100dd91).

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: every change made in Lovable is committed straight to this repository.
- **Full ownership**: this code is yours. Push to `main` on GitHub and your changes sync back into Lovable, ready for your next prompt.

## Development

Prefer working locally? You need Node.js and npm — [install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating).

```sh
git clone <this-repository-url>
cd <repository-name>
npm i
npm run dev
```
