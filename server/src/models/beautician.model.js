import { Db_Pool } from "../config/db_conn.js";
import { CatalogModel } from "./catalog.model.js";

const ACTIVE_BEAUTICIAN_CONDITION = "u.role = 'beautician' AND LOWER(COALESCE(u.status, '')) IN ('active', 'online', 'offline')";

const formatBeautician = (row) => {
    const ratingVal = Number(row.rating) || 0;
    const totalReviews = Number(row.total_reviews) || 0;
    const completedJobs = Number(row.completed_jobs) || 0;
    const rawPic = row.profile_pic ? String(row.profile_pic).trim() : "";

    const rawStatus = String(row.status || "offline").toLowerCase();
    const isActive = rawStatus === "online" || rawStatus === "active";

    return {
        id: row.id,
        name: row.name ? String(row.name).trim() : "Beautician",
        city: row.city || null,
        profile_pic: rawPic || null,
        rating: Number(ratingVal.toFixed(2)),
        total_reviews: totalReviews,
        completed_jobs: completedJobs,
        experience: row.experience !== null && row.experience !== undefined ? Number(row.experience) : 0,
        status: row.status || "offline",
        is_online: rawStatus === "online",
        is_active: isActive
    };
};

export const BeauticianModel = {
    // 1. City-wise beauticians list (highest rating sabse upar)
    getBeauticians: async ({ city, search, status, page = 1, limit = 20 }) => {
        const pageNum = Math.max(1, Number(page) || 1);
        const limitNum = Math.max(1, Math.min(100, Number(limit) || 20));
        const offset = (pageNum - 1) * limitNum;

        let matchedCity = null;
        if (city && String(city).trim()) {
            const cityCheck = await CatalogModel.checkCityAvailability(city);
            if (!cityCheck.isAvailable) {
                return {
                    total: 0,
                    page: pageNum,
                    limit: limitNum,
                    totalPages: 0,
                    service_available: false,
                    message: `Coming soon! We are not available in '${String(city).trim()}' yet.`,
                    available_cities: cityCheck.availableCities,
                    beauticians: []
                };
            }
            matchedCity = cityCheck.matchedCity;
        }

        // Base condition: allow 'inactive' when explicitly requested; otherwise show active/online/offline
        const normalizedStatus = status ? String(status).trim().toLowerCase() : "";
        const whereClauses = [
            normalizedStatus === "inactive"
                ? "u.role = 'beautician'"
                : ACTIVE_BEAUTICIAN_CONDITION
        ];
        const params = [];

        if (matchedCity) {
            whereClauses.push("LOWER(TRIM(u.city)) = LOWER(TRIM(?))");
            params.push(matchedCity);
        }

        if (search && String(search).trim()) {
            whereClauses.push("u.name LIKE ?");
            params.push(`%${String(search).trim()}%`);
        }

        if (normalizedStatus === "active") {
            whereClauses.push("LOWER(COALESCE(u.status, '')) IN ('active', 'online')");
        } else if (normalizedStatus === "inactive") {
            whereClauses.push("LOWER(COALESCE(u.status, '')) IN ('inactive', 'offline', 'blocked', 'suspended')");
        } else if (normalizedStatus === "online" || normalizedStatus === "offline") {
            whereClauses.push("LOWER(u.status) = ?");
            params.push(normalizedStatus);
        }

        const whereSQL = "WHERE " + whereClauses.join(" AND ");

        const [countRows] = await Db_Pool.query(
            `SELECT COUNT(*) AS total FROM users u ${whereSQL}`,
            params
        );
        const total = Number(countRows[0]?.total) || 0;

        const [rows] = await Db_Pool.query(
            `SELECT u.id, u.name, u.city, u.profile_pic, u.experience, u.status,
                    COALESCE(u.rating, 0) AS rating,
                    COALESCE(stats.total_reviews, 0) AS total_reviews,
                    COALESCE(stats.completed_jobs, 0) AS completed_jobs
             FROM users u
             LEFT JOIN (
                 SELECT beautician_id,
                        SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_jobs,
                        SUM(CASE WHEN rating > 0 THEN 1 ELSE 0 END) AS total_reviews
                 FROM appointments
                 WHERE beautician_id IS NOT NULL AND beautician_id > 0
                 GROUP BY beautician_id
             ) stats ON stats.beautician_id = u.id
             ${whereSQL}
             ORDER BY COALESCE(u.rating, 0) DESC, COALESCE(stats.total_reviews, 0) DESC, (LOWER(u.status) = 'online') DESC, u.id ASC
             LIMIT ? OFFSET ?`,
            [...params, limitNum, offset]
        );

        return {
            total,
            page: pageNum,
            limit: limitNum,
            totalPages: Math.ceil(total / limitNum),
            ...(matchedCity ? { city: matchedCity, service_available: true } : {}),
            beauticians: rows.map(formatBeautician)
        };
    },

    // 2. Single beautician public profile + recent reviews
    getBeauticianById: async (id, reviewLimit = 10) => {
        const beauticianId = Number(id);
        if (!Number.isInteger(beauticianId) || beauticianId <= 0) {
            return null;
        }

        const [rows] = await Db_Pool.query(
            `SELECT u.id, u.name, u.city, u.profile_pic, u.experience, u.status,
                    COALESCE(u.rating, 0) AS rating,
                    COALESCE(stats.total_reviews, 0) AS total_reviews,
                    COALESCE(stats.completed_jobs, 0) AS completed_jobs
             FROM users u
             LEFT JOIN (
                 SELECT beautician_id,
                        SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_jobs,
                        SUM(CASE WHEN rating > 0 THEN 1 ELSE 0 END) AS total_reviews
                 FROM appointments
                 WHERE beautician_id = ?
                 GROUP BY beautician_id
             ) stats ON stats.beautician_id = u.id
             WHERE u.id = ? AND ${ACTIVE_BEAUTICIAN_CONDITION}
             LIMIT 1`,
            [beauticianId, beauticianId]
        );

        if (!rows || rows.length === 0) return null;

        const [reviews] = await Db_Pool.query(
            `SELECT a.id, a.booking_id, a.service_name,
                    COALESCE(NULLIF(TRIM(a.customer_name), ''), cu.name, 'Customer') AS customer_name,
                    cu.profile_pic AS customer_image,
                    a.rating, a.review_text, a.created_at
             FROM appointments a
             LEFT JOIN users cu ON a.user_id = cu.id
             WHERE a.beautician_id = ? AND a.rating > 0
             ORDER BY a.id DESC
             LIMIT ?`,
            [beauticianId, Math.max(1, Math.min(50, Number(reviewLimit) || 10))]
        );

        return {
            ...formatBeautician(rows[0]),
            recent_reviews: reviews.map(r => ({
                id: r.id,
                booking_id: r.booking_id,
                service_name: r.service_name,
                customer_name: r.customer_name,
                customer_image: r.customer_image && String(r.customer_image).trim() ? String(r.customer_image).trim() : null,
                rating: Number(r.rating),
                review_text: r.review_text || null,
                created_at: r.created_at
            }))
        };
    },

    // 3. Validate beautician during appointment creation
    validateForBooking: async (beauticianId, city) => {
        const bid = Number(beauticianId);
        if (!Number.isInteger(bid) || bid <= 0) {
            return { error: "Invalid beautician_id", statusCode: 400 };
        }

        const [rows] = await Db_Pool.query(
            `SELECT u.id, u.name, u.city, u.status, u.rating
             FROM users u
             WHERE u.id = ? AND ${ACTIVE_BEAUTICIAN_CONDITION}
             LIMIT 1`,
            [bid]
        );

        const beautician = rows[0];
        if (!beautician) {
            return { error: "Selected beautician not found or currently unavailable", statusCode: 404 };
        }

        if (city && beautician.city && beautician.city.trim().toLowerCase() !== String(city).trim().toLowerCase()) {
            return {
                error: `Selected beautician '${beautician.name}' is not available in ${city}`,
                statusCode: 400
            };
        }

        return { beautician };
    }
};
