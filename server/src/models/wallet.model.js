import { Db_Pool } from "../config/db_conn.js";

export const WalletModel = {
    // 1. User ka current wallet_balance, summary totals aur passbook transactions fetch karna
    getWalletData: async (userId, { type, page = 1, limit = 20 }) => {
        const offset = (Number(page) - 1) * Number(limit);

        // User ka current wallet_balance fetch karein
        const [userRows] = await Db_Pool.query(
            "SELECT id, name, wallet_balance FROM users WHERE id = ? LIMIT 1",
            [userId]
        );
        const walletBalance = Number(userRows[0]?.wallet_balance) || 0;

        // Overall credit & debit summary calculate karein
        const [summaryRows] = await Db_Pool.query(
            `SELECT COUNT(*) AS total_transactions,
                    COALESCE(SUM(CASE WHEN type = 'credit' THEN amount ELSE 0 END), 0) AS total_credited,
                    COALESCE(SUM(CASE WHEN type = 'debit' THEN amount ELSE 0 END), 0) AS total_debited
             FROM wallet_transactions
             WHERE user_id = ?`,
            [userId]
        );
        const summary = summaryRows[0] || {};

        // Optional type filter ('credit' ya 'debit') apply karein
        const whereClauses = ["user_id = ?"];
        const params = [userId];

        if (type && ["credit", "debit"].includes(String(type).toLowerCase())) {
            whereClauses.push("type = ?");
            params.push(String(type).toLowerCase());
        }

        const whereSQL = "WHERE " + whereClauses.join(" AND ");

        const [countRows] = await Db_Pool.query(
            `SELECT COUNT(*) AS total FROM wallet_transactions ${whereSQL}`,
            params
        );
        const total = Number(countRows[0]?.total) || 0;

        const [transactions] = await Db_Pool.query(
            `SELECT id, user_id, amount, type, reason, reference_id, created_at
             FROM wallet_transactions
             ${whereSQL}
             ORDER BY id DESC
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );

        return {
            wallet_balance: walletBalance,
            summary: {
                total_transactions: Number(summary.total_transactions) || 0,
                total_credited: Number(summary.total_credited) || 0,
                total_debited: Number(summary.total_debited) || 0
            },
            total,
            page: Number(page),
            limit: Number(limit),
            totalPages: Math.ceil(total / Number(limit)),
            transactions: transactions.map(t => ({
                ...t,
                amount: Number(t.amount) || 0
            }))
        };
    }
};
