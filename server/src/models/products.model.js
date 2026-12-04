import { Db_Pool } from "../config/db_conn.js";

export const ProductModel = {
    // 1. Sabhi active products fetch karna (Pagination + Search + Category filter ke sath)
    getAllProducts: async ({ search, category, page = 1, limit = 20 }) => {
        const offset = (Number(page) - 1) * Number(limit);
        let whereClauses = ["status = 'active'", "shop = 1"];
        const params = [];

        // Optional search filter (product name ya description me search karega)
        if (search) {
            whereClauses.push("(name LIKE ? OR description LIKE ?)");
            params.push(`%${search}%`, `%${search}%`);
        }

        // Optional category filter (NULL/empty category ko 'General' se match karega)
        if (category) {
            if (category.toLowerCase() === "general") {
                whereClauses.push("(category IS NULL OR TRIM(category) = '' OR LOWER(category) = 'general')");
            } else {
                whereClauses.push("LOWER(TRIM(category)) = LOWER(TRIM(?))");
                params.push(category);
            }
        }

        const whereSQL = "WHERE " + whereClauses.join(" AND ");

        // Total matching products count nikalna (pagination ke liye)
        const [countResult] = await Db_Pool.query(
            `SELECT COUNT(*) as total FROM inventory ${whereSQL}`,
            params
        );
        const total = countResult[0]?.total || 0;

        // Paginated active products list fetch karna
        const [rows] = await Db_Pool.query(
            `SELECT id, name, COALESCE(NULLIF(TRIM(category), ''), 'General') as category, image, 
                    sale_price as price, cost_price, qty as stock, unit, description, gst_percentage, created_at 
             FROM inventory 
             ${whereSQL}
             ORDER BY id DESC 
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );

        return {
            total,
            page: Number(page),
            limit: Number(limit),
            totalPages: Math.ceil(total / Number(limit)),
            products: rows
        };
    },

    // 2. Sabhi active retail product categories fetch karna (with product count)
    getProductCategories: async () => {
        const [rows] = await Db_Pool.query(
            `SELECT 
                COALESCE(NULLIF(TRIM(category), ''), 'General') AS name,
                COUNT(*) AS product_count,
                MIN(image) AS image
             FROM inventory
             WHERE status = 'active' AND shop = 1
             GROUP BY COALESCE(NULLIF(TRIM(category), ''), 'General')
             ORDER BY name ASC`
        );

        // Clean category objects return karna (id/slug ke sath)
        return rows.map((row, index) => ({
            id: index + 1,
            name: row.name,
            slug: row.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, ""),
            product_count: Number(row.product_count) || 0,
            image: row.image || null
        }));
    },

    // 3. Single product details by ID
    getProductById: async (id) => {
        const [rows] = await Db_Pool.query(
            `SELECT id, name, COALESCE(NULLIF(TRIM(category), ''), 'General') as category, image, 
                    sale_price as price, cost_price, qty as stock, unit, description, gst_percentage, created_at 
             FROM inventory 
             WHERE id = ? AND status = 'active' AND shop = 1 
             LIMIT 1`,
            [id]
        );
        return rows[0] || null;
    },

    // 4. Stock check helper
    checkStock: async (id) => {
        const [rows] = await Db_Pool.query(
            "SELECT id, name, qty as stock, sale_price as price FROM inventory WHERE id = ? AND status = 'active'",
            [id]
        );
        return rows[0] || null;
    }
};
