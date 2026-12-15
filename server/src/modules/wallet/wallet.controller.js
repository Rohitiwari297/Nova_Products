import { asyncHandler } from "../../utils/asyncHandler.js";
import { WalletModel } from "../../models/wallet.model.js";

// ========================================================
// 1. GET WALLET BALANCE & TRANSACTIONS (GET /api/v1/wallet & /api/v1/wallet/transactions)
// Logged-in customer ka wallet balance aur credit/debit passbook history return karta hai
// ========================================================
export const getWallet = asyncHandler(async (req, res) => {
    const userId = req.user.id;
    const { type, page = 1, limit = 20 } = req.query;

    const walletData = await WalletModel.getWalletData(userId, { type, page, limit });

    res.json({
        success: true,
        count: walletData.transactions.length,
        ...walletData
    });
});
