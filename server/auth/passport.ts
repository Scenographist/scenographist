import passport from "passport";
import { Strategy as GoogleStrategy } from "passport-google-oauth20";
import { Strategy as TwitterStrategy } from "passport-twitter";
import { Strategy as LocalStrategy } from "passport-local";
import bcrypt from "bcryptjs";
import { db } from "../db";
import { users, type User } from "@shared/schema";
import { eq, or } from "drizzle-orm";

declare global {
  namespace Express {
    interface User {
      id: string;
      email: string | null;
      firstName: string | null;
      lastName: string | null;
      profileImageUrl: string | null;
    }
  }
}

export function setupPassport() {
  passport.serializeUser((user: Express.User, done) => {
    done(null, user.id);
  });

  passport.deserializeUser(async (id: string, done) => {
    try {
      const [user] = await db.select().from(users).where(eq(users.id, id));
      if (user) {
        done(null, {
          id: user.id,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          profileImageUrl: user.profileImageUrl,
        });
      } else {
        done(null, false);
      }
    } catch (error) {
      done(error, false);
    }
  });

  passport.use(
    new LocalStrategy(
      { usernameField: "email", passwordField: "password" },
      async (email, password, done) => {
        try {
          const [user] = await db.select().from(users).where(eq(users.email, email.toLowerCase()));
          
          if (!user) {
            return done(null, false, { message: "Invalid email or password" });
          }

          if (!user.passwordHash) {
            return done(null, false, { message: "Please sign in with your social account" });
          }

          const isValid = await bcrypt.compare(password, user.passwordHash);
          if (!isValid) {
            return done(null, false, { message: "Invalid email or password" });
          }

          return done(null, {
            id: user.id,
            email: user.email,
            firstName: user.firstName,
            lastName: user.lastName,
            profileImageUrl: user.profileImageUrl,
          });
        } catch (error) {
          return done(error);
        }
      }
    )
  );

  const googleClientId = process.env.GOOGLE_CLIENT_ID;
  const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET;
  
  if (googleClientId && googleClientSecret) {
    passport.use(
      new GoogleStrategy(
        {
          clientID: googleClientId,
          clientSecret: googleClientSecret,
          callbackURL: "/api/auth/google/callback",
          proxy: true,
        },
        async (accessToken, refreshToken, profile, done) => {
          try {
            const email = profile.emails?.[0]?.value?.toLowerCase();
            const googleId = profile.id;

            const conditions = [eq(users.googleId, googleId)];
            if (email) {
              conditions.push(eq(users.email, email));
            }
            let [user] = await db
              .select()
              .from(users)
              .where(conditions.length > 1 ? or(...conditions) : conditions[0]);

            if (user) {
              if (!user.googleId) {
                await db
                  .update(users)
                  .set({ 
                    googleId,
                    profileImageUrl: profile.photos?.[0]?.value || user.profileImageUrl,
                    updatedAt: new Date()
                  })
                  .where(eq(users.id, user.id));
              }
            } else {
              const [newUser] = await db
                .insert(users)
                .values({
                  email,
                  firstName: profile.name?.givenName || null,
                  lastName: profile.name?.familyName || null,
                  profileImageUrl: profile.photos?.[0]?.value || null,
                  googleId,
                  authProvider: "google",
                })
                .returning();
              user = newUser;
            }

            return done(null, {
              id: user.id,
              email: user.email,
              firstName: user.firstName,
              lastName: user.lastName,
              profileImageUrl: user.profileImageUrl,
            });
          } catch (error) {
            return done(error as Error);
          }
        }
      )
    );
  }

  const twitterApiKey = process.env.TWITTER_API_KEY;
  const twitterApiSecret = process.env.TWITTER_API_SECRET;
  
  if (twitterApiKey && twitterApiSecret) {
    passport.use(
      new TwitterStrategy(
        {
          consumerKey: twitterApiKey,
          consumerSecret: twitterApiSecret,
          callbackURL: "/api/auth/twitter/callback",
          includeEmail: true,
        },
        async (token: string, tokenSecret: string, profile: any, done: any) => {
          try {
            const email = profile.emails?.[0]?.value?.toLowerCase();
            const twitterId = profile.id;

            const conditions = [eq(users.twitterId, twitterId)];
            if (email) {
              conditions.push(eq(users.email, email));
            }
            let [user] = await db
              .select()
              .from(users)
              .where(conditions.length > 1 ? or(...conditions) : conditions[0]);

            if (user) {
              if (!user.twitterId) {
                await db
                  .update(users)
                  .set({ 
                    twitterId,
                    profileImageUrl: profile.photos?.[0]?.value || user.profileImageUrl,
                    updatedAt: new Date()
                  })
                  .where(eq(users.id, user.id));
              }
            } else {
              const nameParts = profile.displayName?.split(" ") || [];
              const [newUser] = await db
                .insert(users)
                .values({
                  email,
                  firstName: nameParts[0] || null,
                  lastName: nameParts.slice(1).join(" ") || null,
                  profileImageUrl: profile.photos?.[0]?.value?.replace("_normal", "") || null,
                  twitterId,
                  authProvider: "twitter",
                })
                .returning();
              user = newUser;
            }

            return done(null, {
              id: user.id,
              email: user.email,
              firstName: user.firstName,
              lastName: user.lastName,
              profileImageUrl: user.profileImageUrl,
            });
          } catch (error) {
            return done(error as Error);
          }
        }
      )
    );
  }
}

export async function registerUser(email: string, password: string, firstName?: string, lastName?: string) {
  const existingUser = await db.select().from(users).where(eq(users.email, email.toLowerCase()));
  
  if (existingUser.length > 0) {
    throw new Error("Email already registered");
  }

  const passwordHash = await bcrypt.hash(password, 12);
  
  const [user] = await db
    .insert(users)
    .values({
      email: email.toLowerCase(),
      passwordHash,
      firstName: firstName || null,
      lastName: lastName || null,
      authProvider: "email",
    })
    .returning();

  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    profileImageUrl: user.profileImageUrl,
  };
}
