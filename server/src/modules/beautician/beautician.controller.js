import { asyncHandler } from "../../utils/asyncHandler.js";
import { BeauticianModel } from "../../models/beautician.model.js";

// ========================================================
// 1. GET BEAUTICIANS LIST (GET /api/v1/beauticians?city=&search=&status=&page=1&limit=20)
// Booking ke time city-wise beauticians ki profile dikhata hai, highest rating sabse upar
// ========================================================
export const getBeauticians = asyncHandler(async (req, res) => {
    const { city, search, status, page = 1, limit = 20 } = req.query;

    const result = await BeauticianModel.getBeauticians({
        city,
        search,
        status,
        page,
        limit
    });

    res.json({
        success: true,
        count: result.beauticians.length,
        ...result
    });
});

// ========================================================
// 2. GET SINGLE BEAUTICIAN PROFILE (GET /api/v1/beauticians/:id)
// Single beautician ki public profile, stats aur recent customer reviews
// ========================================================
export const getBeauticianById = asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { reviews_limit = 10 } = req.query;

    const beautician = await BeauticianModel.getBeauticianById(id, reviews_limit);

    if (!beautician) {
        return res.status(404).json({
            success: false,
            message: `Beautician with ID ${id} not found`
        });
    }

    res.json({
        success: true,
        beautician
    });
});
