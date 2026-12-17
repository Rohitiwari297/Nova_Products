import { Db_Pool } from "../config/db_conn.js";
import crypto from "crypto";

export const ReferralModel = {
    // 1. Unique REFXXXXXX referral code generate karna (e.g. REF8A4B2C)
    generateUniqueCode: async () => {
        for (let attempt = 0; attempt < 5; attempt++) {
            const hex = crypto.randomBytes(3).toString("hex").toUpperCase();
            const code = `REF${hex}`;
            const [existing] = await Db_Pool.query(
                "SELECT id FROM users WHERE referral_code = ? LIMIT 1",
                [code]
            );
            if (existing.length === 0) return code;
        }
        return `REF${Date.now().toString(36).toUpperCase().slice(-6)}`;
    },

    // 2. Agar kisi purane customer ke paas referral_code null hai to auto-generate karke save karna
    ensureUserReferralCode: async (userId) => {
        const [rows] = await Db_Pool.query(
            "SELECT id, name, referral_code, wallet_balance FROM users WHERE id = ? LIMIT 1",
            [userId]
        );
        const user = rows[0];
        if (!user) return null;

        if (!user.referral_code) {
            const newCode = await ReferralModel.generateUniqueCode();
            await Db_Pool.query(
                "UPDATE users SET referral_code = ? WHERE id = ?",
                [newCode, userId]
            );
            user.referral_code = newCode;
        }
        return user;
    },

    // 3. referral_settings table se active reward amount padhna (default 50)
    getReferralSettings: async () => {
        const [rows] = await Db_Pool.query("SELECT * FROM referral_settings LIMIT 1");
        const row = rows[0];
        if (!row) {
            return { enabled: true, customer_enabled: true, customer_reward: 50 };
        }
        return {
            enabled: Boolean(row.enabled),
            customer_enabled: Boolean(row.customer_enabled),
            customer_reward: Number(row.customer_reward) || 50
        };
    },

    // 4. Referral code se referrer user find karna
    findReferrerByCode: async (code) => {
        if (!code || !String(code).trim()) return null;
        const [rows] = await Db_Pool.query(
            `SELECT id, name, role, referral_code
             FROM users
             WHERE UPPER(TRIM(referral_code)) = UPPER(TRIM(?))
               AND status = 'active'
             LIMIT 1`,
            [String(code).trim()]
        );
        return rows[0] || null;
    },

    // 5. First-time registration par ₹50 bonus (New user + Referrer wallet credit + referral_logs)
    applySignupReferral: async ({ newUserId, newUserName, newUserRole = "customer", referrer }) => {
        if (!referrer || !newUserId || Number(referrer.id) === Number(newUserId)) {
            return { applied: false, reward_amount: 0 };
        }

        const settings = await ReferralModel.getReferralSettings();
        if (!settings.enabled || !settings.customer_enabled || settings.customer_reward <= 0) {
            return { applied: false, reward_amount: 0 };
        }

        const rewardAmount = settings.customer_reward;
        const conn = await Db_Pool.getConnection();

        try {
            await conn.beginTransaction();

            // Duplicate check: is user ko pehle kabhi referral bonus mil chuka hai kya
            const [existingLog] = await conn.query(
                "SELECT id FROM referral_logs WHERE referred_id = ? LIMIT 1",
                [newUserId]
            );
            if (existingLog.length > 0) {
                await conn.rollback();
                return { applied: false, reward_amount: 0 };
            }

            // A. Naye (second) user ke wallet me ₹50 welcome referral bonus credit karein
            await conn.query(
                "UPDATE users SET wallet_balance = COALESCE(wallet_balance, 0) + ? WHERE id = ?",
                [rewardAmount, newUserId]
            );
            await conn.query(
                "INSERT INTO wallet_transactions (user_id, amount, type, reason, reference_id) VALUES (?, ?, 'credit', ?, ?)",
                [newUserId, rewardAmount, `Referral signup bonus (code: ${referrer.referral_code})`, referrer.referral_code]
            );

            // B. Share karne wale (referrer) user ke wallet me bhi ₹50 referral reward credit karein
            await conn.query(
                "UPDATE users SET wallet_balance = COALESCE(wallet_balance, 0) + ? WHERE id = ?",
                [rewardAmount, referrer.id]
            );
            await conn.query(
                "INSERT INTO wallet_transactions (user_id, amount, type, reason, reference_id) VALUES (?, ?, 'credit', ?, ?)",
                [referrer.id, rewardAmount, `Referral bonus for inviting ${newUserName || "a friend"}`, String(newUserId)]
            );

            // C. referral_logs table me record save karein
            await conn.query(
                `INSERT INTO referral_logs (referrer_id, referred_id, referrer_role, referred_role, reward_amount, status)
                 VALUES (?, ?, ?, ?, ?, 'credited')`,
                [referrer.id, newUserId, referrer.role || "customer", newUserRole, rewardAmount]
            );

            await conn.commit();

            return {
                applied: true,
                reward_amount: rewardAmount,
                referred_by: referrer.id,
                referrer_code: referrer.referral_code
            };
        } catch (err) {
            await conn.rollback();
            throw err;
        } finally {
            conn.release();
        }
    },

    // 6. User ke share dashboard ke liye code, share text/link, aur referral history fetch karna
    getUserReferralDashboard: async (userId) => {
        const user = await ReferralModel.ensureUserReferralCode(userId);
        if (!user) return null;

        const settings = await ReferralModel.getReferralSettings();

        const [logs] = await Db_Pool.query(
            `SELECT rl.id, rl.referred_id, rl.reward_amount, rl.status, rl.created_at,
                    COALESCE(u.name, 'Customer') AS referred_name
             FROM referral_logs rl
             LEFT JOIN users u ON rl.referred_id = u.id
             WHERE rl.referrer_id = ?
             ORDER BY rl.id DESC`,
            [userId]
        );

        const totalEarned = logs
            .filter(l => l.status === "credited")
            .reduce((sum, l) => sum + (Number(l.reward_amount) || 0), 0);

        return {
            referral_code: user.referral_code,
            reward_amount: settings.customer_reward,
            referral_enabled: settings.enabled && settings.customer_enabled,
            wallet_balance: Number(user.wallet_balance) || 0,
            share_link: `https://novabeauty.org.in/?ref=${user.referral_code}`,
            share_message: `Join Nova Beauty for home salon services! Use my referral code ${user.referral_code} during first-time registration and get ₹${settings.customer_reward} in your wallet. Download/Visit: https://novabeauty.org.in/?ref=${user.referral_code}`,
            stats: {
                total_referrals: logs.length,
                total_earned: Math.round(totalEarned * 100) / 100
            },
            referrals: logs.map(l => ({
                ...l,
                reward_amount: Number(l.reward_amount) || 0
            }))
        };
    }
};
