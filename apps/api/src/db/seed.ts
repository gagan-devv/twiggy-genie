import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { eq, sql as drizzleSql } from 'drizzle-orm';
import { CITY_DEFAULT_COORDS, type Allergen, type VegType } from '@twiggy/shared';
import { hashPassword } from '../auth/password.js';
import { createDb, type Database } from './client.js';
import { dishes, restaurants, userProfiles, users } from './schema.js';

interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: Allergen[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export const EVALUATOR_USER_ID = '00000000-0000-4000-8000-000000000001';

export async function seedDatabase(
  db: Database,
  datasetDir = resolve(import.meta.dirname, '../../../../dataset/twiggy_genie_v1'),
): Promise<{ restaurantsCount: number; dishesCount: number; evaluatorEmail: string }> {
  const [restaurantsRaw, dishesRaw] = await Promise.all([
    readFile(resolve(datasetDir, 'restaurants.json'), 'utf8'),
    readFile(resolve(datasetDir, 'dishes.json'), 'utf8'),
  ]);

  const restaurantRows: RawRestaurant[] = JSON.parse(restaurantsRaw);
  const dishRows: RawDish[] = JSON.parse(dishesRaw);

  if (restaurantRows.length > 0) {
    await db
      .insert(restaurants)
      .values(
        restaurantRows.map((r) => ({
          id: r.id,
          name: r.name,
          city: r.city,
          cuisine: r.cuisine,
          description: r.description,
          lat: r.lat,
          lng: r.lng,
          rating: r.rating,
          openHours: r.open_hours,
          isOpen: r.is_open,
          priceBand: r.price_band,
        })),
      )
      .onConflictDoUpdate({
        target: restaurants.id,
        set: {
          name: drizzleSql`excluded.name`,
          city: drizzleSql`excluded.city`,
          cuisine: drizzleSql`excluded.cuisine`,
          description: drizzleSql`excluded.description`,
          lat: drizzleSql`excluded.lat`,
          lng: drizzleSql`excluded.lng`,
          rating: drizzleSql`excluded.rating`,
          openHours: drizzleSql`excluded.open_hours`,
          isOpen: drizzleSql`excluded.is_open`,
          priceBand: drizzleSql`excluded.price_band`,
        },
      });
  }

  const BATCH_SIZE = 500;
  for (let i = 0; i < dishRows.length; i += BATCH_SIZE) {
    const batch = dishRows.slice(i, i + BATCH_SIZE);
    await db
      .insert(dishes)
      .values(
        batch.map((d) => ({
          id: d.id,
          restaurantId: d.restaurant_id,
          name: d.name,
          vegType: d.veg_type,
          jainFriendly: d.jain_friendly,
          spiceLevel: d.spice_level,
          allergens: d.allergens,
          price: d.price,
          prepMinutes: d.prep_minutes,
          rating: d.rating,
        })),
      )
      .onConflictDoUpdate({
        target: dishes.id,
        set: {
          restaurantId: drizzleSql`excluded.restaurant_id`,
          name: drizzleSql`excluded.name`,
          vegType: drizzleSql`excluded.veg_type`,
          jainFriendly: drizzleSql`excluded.jain_friendly`,
          spiceLevel: drizzleSql`excluded.spice_level`,
          allergens: drizzleSql`excluded.allergens`,
          price: drizzleSql`excluded.price`,
          prepMinutes: drizzleSql`excluded.prep_minutes`,
          rating: drizzleSql`excluded.rating`,
        },
      });
  }

  const evaluatorEmail = (
    process.env.SEED_EVALUATOR_EMAIL ?? 'evaluator@twiggy.local'
  ).toLowerCase();
  const evaluatorPassword = process.env.SEED_EVALUATOR_PASSWORD ?? 'evaluator-pass-123';
  const passwordHash = hashPassword(evaluatorPassword);
  const coords = CITY_DEFAULT_COORDS.Bengaluru;

  const existingEval = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, evaluatorEmail))
    .limit(1);

  const evalUserId = existingEval[0]?.id ?? EVALUATOR_USER_ID;

  await db
    .insert(users)
    .values({
      id: evalUserId,
      email: evaluatorEmail,
      passwordHash,
      name: 'Twiggy Evaluator',
      role: 'evaluator',
    })
    .onConflictDoUpdate({
      target: users.id,
      set: {
        email: evaluatorEmail,
        passwordHash,
        name: 'Twiggy Evaluator',
        role: 'evaluator',
      },
    });

  await db
    .insert(userProfiles)
    .values({
      userId: evalUserId,
      diet: 'nonveg',
      allergens: [],
      defaultCity: 'Bengaluru',
      defaultAddress: coords.address,
      defaultLat: coords.lat,
      defaultLng: coords.lng,
      budgetCap: null,
    })
    .onConflictDoUpdate({
      target: userProfiles.userId,
      set: {
        diet: 'nonveg',
        allergens: [],
        defaultCity: 'Bengaluru',
        defaultAddress: coords.address,
        defaultLat: coords.lat,
        defaultLng: coords.lng,
      },
    });

  return {
    restaurantsCount: restaurantRows.length,
    dishesCount: dishRows.length,
    evaluatorEmail,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { db, sql } = createDb();
  seedDatabase(db)
    .then((res) => {
      console.log(
        `Seeded ${res.restaurantsCount} restaurants, ${res.dishesCount} dishes, evaluator=${res.evaluatorEmail}`,
      );
    })
    .finally(() => sql.end());
}
