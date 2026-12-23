import { Router, Request, Response, NextFunction } from "express";
import passport from "passport";
import { registerUser } from "./passport";
import { z } from "zod";

const router = Router();

const registerSchema = z.object({
  email: z.string().email("Invalid email address"),
  password: z.string().min(8, "Password must be at least 8 characters"),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
});

const loginSchema = z.object({
  email: z.string().email("Invalid email address"),
  password: z.string().min(1, "Password is required"),
});

router.post("/api/auth/register", async (req: Request, res: Response) => {
  try {
    const validatedData = registerSchema.parse(req.body);
    const user = await registerUser(
      validatedData.email,
      validatedData.password,
      validatedData.firstName,
      validatedData.lastName
    );
    
    req.login(user, (err) => {
      if (err) {
        return res.status(500).json({ message: "Failed to create session" });
      }
      return res.json(user);
    });
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: error.issues[0].message });
    }
    if (error.message === "Email already registered") {
      return res.status(409).json({ message: error.message });
    }
    console.error("Registration error:", error);
    return res.status(500).json({ message: "Registration failed" });
  }
});

router.post("/api/auth/login", (req: Request, res: Response, next: NextFunction) => {
  try {
    loginSchema.parse(req.body);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: error.issues[0].message });
    }
    return res.status(400).json({ message: "Invalid request" });
  }

  passport.authenticate("local", (err: any, user: any, info: any) => {
    if (err) {
      console.error("Login error:", err);
      return res.status(500).json({ message: "Login failed" });
    }
    if (!user) {
      return res.status(401).json({ message: info?.message || "Invalid credentials" });
    }
    req.login(user, (loginErr) => {
      if (loginErr) {
        return res.status(500).json({ message: "Failed to create session" });
      }
      return res.json(user);
    });
  })(req, res, next);
});

router.get("/api/auth/google", passport.authenticate("google", { scope: ["profile", "email"] }));

router.get(
  "/api/auth/google/callback",
  passport.authenticate("google", { failureRedirect: "/login?error=google_failed" }),
  (req: Request, res: Response) => {
    res.redirect("/dashboard");
  }
);

router.get("/api/auth/twitter", passport.authenticate("twitter"));

router.get(
  "/api/auth/twitter/callback",
  passport.authenticate("twitter", { failureRedirect: "/login?error=twitter_failed" }),
  (req: Request, res: Response) => {
    res.redirect("/dashboard");
  }
);

router.get("/api/auth/user", (req: Request, res: Response) => {
  if (req.isAuthenticated() && req.user) {
    return res.json(req.user);
  }
  return res.status(401).json({ message: "Not authenticated" });
});

router.post("/api/logout", (req: Request, res: Response) => {
  req.logout((err) => {
    if (err) {
      return res.status(500).json({ message: "Logout failed" });
    }
    req.session.destroy((sessionErr) => {
      if (sessionErr) {
        console.error("Session destroy error:", sessionErr);
      }
      res.clearCookie("connect.sid");
      return res.json({ message: "Logged out successfully" });
    });
  });
});

export const authRouter = router;
