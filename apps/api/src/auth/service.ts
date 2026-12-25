import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import {
  AppError,
  CITY_DEFAULT_COORDS,
  ERROR_CODES,
  normalizeDiet,
  signJwt,
  type AuthResponse,
  type City,
  type EvalTokenInput,
  type EvalTokenResponse,
  type LoginInput,
  type RegisterInput,
  type UpdateProfileInput,
  type UserProfile,
} from '@twiggy/shared';
import type { Database } from '../db/client.js';
import { userProfiles, users } from '../db/schema.js';
import { hashPassword, verifyPassword } from './password.js';

// Names a city can go by in a typed address, including the older spellings.
const CITY_NAMES: Record<City, string[]> = {
  Bengaluru: ['bengaluru', 'bangalore'],
  Mumbai: ['mumbai', 'bombay'],
  Delhi: ['delhi'],
  Hyderabad: ['hyderabad'],
  Chennai: ['chennai', 'madras'],
  Pune: ['pune'],
};

// What may stand between a city name and the end of its part: a state, "India", a PIN, punctuation.
const AFTER_CITY =
  '(?:[^\\p{L}]|\\b(?:karnataka|maharashtra|telangana|andhra pradesh|tamil ?nadu|india|pin ?code|pin)\\b)*$';

const CITY_PATTERNS = (Object.keys(CITY_NAMES) as City[]).map((city) => {
  const name = `\\b(?:${CITY_NAMES[city].join('|')})\\b${AFTER_CITY}`;
  return {
    city,
    endsPart: new RegExp(name, 'iu'),
    isWholePart: new RegExp(`^[^\\p{L}]*(?:(?:new|navi) )?${name}`, 'iu'),
  };
});

// A part that starts like this names a landmark, not the place itself.
const LANDMARK = /^[^\p{L}]*(?:near|nr|opposite|opp|behind|beside|next to)\b/iu;

/**
 * The city an address is in: the last city name that ends its comma part. A city name followed
 * by other words is part of another name ("Delhi Public School Road", "Hyderabad House") and is
 * not counted. Once the own city stands as a part of its own, only a later part that is nothing
 * but another city overrules it.
 */
function addressCity(address: string, ownCity: City): City | undefined {
  let found: City | undefined;
  let ownCityIsPart = false;
  for (const part of address.split(/[,;\n]/)) {
    if (LANDMARK.test(part)) continue;
    const match = CITY_PATTERNS.find(({ endsPart }) => endsPart.test(part));
    if (!match) continue;
    const isWholePart = match.isWholePart.test(part);
    if (match.city === ownCity) ownCityIsPart ||= isWholePart;
    else if (ownCityIsPart && !isWholePart) continue;
    found = match.city;
  }
  return found;
}

/** Refuses an address that is in another supported city. When the address names no city, it is accepted. */
function assertAddressInCity(address: string, city: City): void {
  const other = addressCity(address, city);
  if (other && other !== city) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      `The address is in ${other}, but the delivery city is ${city}. Choose ${other} as the city or enter an address in ${city}.`,
      { address_city: other, default_city: city },
    );
  }
}

export class AuthService {
  constructor(private readonly db: Database) {}

  async register(input: RegisterInput): Promise<AuthResponse> {
    const existing = await this.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, input.email.toLowerCase()))
      .limit(1);

    if (existing.length > 0) {
      throw new AppError(ERROR_CODES.EMAIL_EXISTS, 'Email is already registered');
    }

    const city: City = input.default_city ?? 'Bengaluru';
    if (input.default_address !== undefined) assertAddressInCity(input.default_address, city);
    const coords = CITY_DEFAULT_COORDS[city];
    const passwordHash = hashPassword(input.password);

    const created = await this.db.transaction(async (tx) => {
      const [user] = await tx
        .insert(users)
        .values({
          email: input.email.toLowerCase(),
          passwordHash,
          name: input.name,
          role: 'user',
        })
        .returning();

      const [profile] = await tx
        .insert(userProfiles)
        .values({
          userId: user.id,
          diet: normalizeDiet(input.diet ?? 'nonveg'),
          allergens: input.allergens ?? [],
          defaultCity: city,
          defaultAddress: input.default_address ?? coords.address,
          defaultLat: coords.lat,
          defaultLng: coords.lng,
          budgetCap: input.budget_cap ?? null,
        })
        .returning();

      return { user, profile };
    });

    const token = await signJwt({
      sub: created.user.id,
      email: created.user.email,
      role: created.user.role,
    });

    return {
      token,
      user: {
        id: created.user.id,
        email: created.user.email,
        name: created.user.name,
        role: created.user.role,
        created_at: created.user.createdAt.toISOString(),
      },
      profile: this.mapProfile(created.user, created.profile),
    };
  }

  async login(input: LoginInput): Promise<AuthResponse> {
    const [user] = await this.db
      .select()
      .from(users)
      .where(eq(users.email, input.email.toLowerCase()))
      .limit(1);

    if (!user || !verifyPassword(input.password, user.passwordHash)) {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 'Invalid email or password');
    }

    const [profile] = await this.db
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.userId, user.id))
      .limit(1);

    if (!profile) {
      throw new AppError(ERROR_CODES.NOT_FOUND, 'User profile not found');
    }

    const token = await signJwt({
      sub: user.id,
      email: user.email,
      role: user.role,
    });

    return {
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        created_at: user.createdAt.toISOString(),
      },
      profile: this.mapProfile(user, profile),
    };
  }

  async getProfile(userId: string): Promise<UserProfile> {
    const [row] = await this.db
      .select({
        user: users,
        profile: userProfiles,
      })
      .from(users)
      .innerJoin(userProfiles, eq(users.id, userProfiles.userId))
      .where(eq(users.id, userId))
      .limit(1);

    if (!row) {
      throw new AppError(ERROR_CODES.NOT_FOUND, 'User profile not found');
    }

    return this.mapProfile(row.user, row.profile);
  }

  async updateProfile(userId: string, input: UpdateProfileInput): Promise<UserProfile> {
    const current = await this.getProfile(userId);
    const nextCity = input.default_city ?? current.default_city;
    const cityCoords = CITY_DEFAULT_COORDS[nextCity];
    if (input.default_address !== undefined) assertAddressInCity(input.default_address, nextCity);

    const updates: Partial<typeof userProfiles.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (input.diet !== undefined) updates.diet = normalizeDiet(input.diet);
    if (input.allergens !== undefined) updates.allergens = input.allergens;
    if (input.default_city !== undefined) {
      updates.defaultCity = input.default_city;
      if (input.default_address === undefined) {
        updates.defaultAddress = cityCoords.address;
      }
      if (input.default_lat === undefined) updates.defaultLat = cityCoords.lat;
      if (input.default_lng === undefined) updates.defaultLng = cityCoords.lng;
    }
    if (input.default_address !== undefined) updates.defaultAddress = input.default_address;
    if (input.default_lat !== undefined) updates.defaultLat = input.default_lat;
    if (input.default_lng !== undefined) updates.defaultLng = input.default_lng;
    if (input.budget_cap !== undefined) updates.budgetCap = input.budget_cap;

    await this.db.update(userProfiles).set(updates).where(eq(userProfiles.userId, userId));

    return this.getProfile(userId);
  }

  async createEvalToken(input: EvalTokenInput): Promise<EvalTokenResponse> {
    const email = `eval-${randomUUID()}@twiggy.local`;
    const passwordHash = hashPassword(randomUUID());
    const coords = CITY_DEFAULT_COORDS[input.city];
    const diet = normalizeDiet(input.diet);

    const user = await this.db.transaction(async (tx) => {
      const [createdUser] = await tx
        .insert(users)
        .values({
          email,
          passwordHash,
          name: 'Eval User',
          role: 'user',
        })
        .returning();

      await tx.insert(userProfiles).values({
        userId: createdUser.id,
        diet,
        allergens: input.allergens ?? [],
        defaultCity: input.city,
        defaultAddress: coords.address,
        defaultLat: coords.lat,
        defaultLng: coords.lng,
        budgetCap: input.budget ?? 500,
      });

      return createdUser;
    });

    const token = await signJwt({
      sub: user.id,
      email: user.email,
      role: user.role,
    });

    return { token };
  }

  private mapProfile(
    user: typeof users.$inferSelect,
    profile: typeof userProfiles.$inferSelect,
  ): UserProfile {
    const city = (profile.defaultCity as City) || 'Bengaluru';
    return {
      user_id: user.id,
      email: user.email,
      name: user.name,
      diet: profile.diet,
      allergens: profile.allergens,
      default_city: city,
      default_address: profile.defaultAddress,
      default_lat: profile.defaultLat,
      default_lng: profile.defaultLng,
      budget_cap: profile.budgetCap,
    };
  }
}
