import { Db_Pool } from "../config/db_conn.js";

export const CatalogModel = {
    // 1. Get all active operational cities
    getCities: async () => {
        const [rows] = await Db_Pool.query(
            "SELECT id, name, state, status FROM cities WHERE status = 'active' ORDER BY name ASC"
        );
        return rows;
    },

    // 1b. Check karein ki di gayi city active operational cities me hai ya nahi
    checkCityAvailability: async (cityName) => {
        const cities = await CatalogModel.getCities();
        const cleanInput = String(cityName || "").trim().toLowerCase();
        const matched = cities.find(c => String(c.name || "").trim().toLowerCase() === cleanInput);

        return {
            isAvailable: Boolean(matched),
            matchedCity: matched ? matched.name : null,
            availableCities: cities.map(c => c.name)
        };
    },

    // 2. Get active promotional banners (with position & redirect support)
    getBanners: async (city) => {
        let query = "SELECT id, image, title, link, position, redirect_type, redirect_id, sort_order FROM banners WHERE status = 'active'";
        const params = [];

        if (city) {
            query += " AND (target_cities LIKE ? OR target_cities IS NULL OR target_cities = '' OR target_cities = '[]')";
            params.push(`%${city}%`);
        }

        query += " ORDER BY sort_order ASC, id DESC";
        const [rows] = await Db_Pool.query(query, params);
        return rows.map(b => {
            const pos = ["top", "middle", "bottom"].includes((b.position || "").toLowerCase())
                ? b.position.toLowerCase()
                : "top";
            const link = b.link || null;
            const redirType = b.redirect_type || (link && /^https?:\/\//i.test(link) ? "external" : "screen");
            return {
                id: b.id,
                title: b.title || "",
                image: b.image,
                position: pos,
                sort_order: b.sort_order || 0,
                link,
                redirect: {
                    type: redirType,
                    target_id: b.redirect_id || null,
                    url: link
                }
            };
        });
    },

    // 2b. Home Screen Unified Data (Categories, Top/Middle/Bottom Banners with redirect, 2 Services per Category, Nearby Services)
    getHomeData: async ({ city, type = "service", userId = null }) => {
        // 1. Operational city availability check
        let cityCheck = null;
        let activeCity = city ? String(city).trim() : null;
        if (activeCity) {
            cityCheck = await CatalogModel.checkCityAvailability(activeCity);
            if (cityCheck.matchedCity) activeCity = cityCheck.matchedCity;
        }

        // 2. Banners grouped by top, middle, bottom (each with redirect)
        const allBanners = await CatalogModel.getBanners(activeCity);
        const groupedBanners = {
            top: allBanners.filter(b => b.position === "top"),
            middle: allBanners.filter(b => b.position === "middle"),
            bottom: allBanners.filter(b => b.position === "bottom"),
            all: allBanners
        };

        // 3. Service Categories
        const categories = await CatalogModel.getCategories(activeCity);

        // 4. All active services fetch karke har category ke top 2 services group karein
        const [allServices] = await Db_Pool.query(
            `SELECT id, name, price, duration, category, about, image, offer_percentage, offer_text, gst_percentage
             FROM services
             WHERE status = 'active'
             ORDER BY id ASC`
        );

        const servicesByCat = {};
        allServices.forEach(s => {
            const catKey = String(s.category || "").trim().toUpperCase();
            if (!servicesByCat[catKey]) servicesByCat[catKey] = [];
            if (servicesByCat[catKey].length < 2) {
                servicesByCat[catKey].push({
                    id: s.id,
                    name: String(s.name || "").replace(/\s+/g, " ").trim(),
                    price: Number(s.price) || 0,
                    duration: s.duration || null,
                    category: s.category,
                    image: s.image || null,
                    offer_percentage: Number(s.offer_percentage) || 0,
                    offer_text: s.offer_text || null
                });
            }
        });

        // 2 Services with Category Name
        const categoryServices = categories
            .map(cat => {
                const catKey = String(cat.name || "").trim().toUpperCase();
                return {
                    category_id: cat.id,
                    category_name: cat.name,
                    category_image: cat.image || null,
                    services: servicesByCat[catKey] || []
                };
            })
            .filter(section => section.services.length > 0);

        // 5. Nearby Services & City Beautician Availability
        let nearbyBeauticiansCount = 0;
        if (activeCity) {
            const [bRows] = await Db_Pool.query(
                "SELECT COUNT(*) AS cnt FROM users WHERE role = 'beautician' AND LOWER(TRIM(city)) = LOWER(TRIM(?)) AND status = 'active'",
                [activeCity]
            );
            nearbyBeauticiansCount = Number(bRows[0]?.cnt) || 0;
        }

        // Popular / Nearby services (top 10 across categories)
        const nearbyServices = allServices.slice(0, 10).map(s => ({
            id: s.id,
            name: String(s.name || "").replace(/\s+/g, " ").trim(),
            price: Number(s.price) || 0,
            duration: s.duration || null,
            category: s.category,
            image: s.image || null,
            offer_percentage: Number(s.offer_percentage) || 0,
            offer_text: s.offer_text || null,
            available_in_city: cityCheck ? cityCheck.isAvailable : true
        }));

        // 6. Optional header badges (unread notifications & cart items) agar user logged-in hai
        let unreadNotifications = 0;
        let cartCount = 0;
        if (userId) {
            const [nRows] = await Db_Pool.query(
                "SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = ? AND is_read = 0",
                [userId]
            );
            const [cRows] = await Db_Pool.query(
                "SELECT COALESCE(SUM(quantity), 0) AS cnt FROM user_cart WHERE user_id = ?",
                [userId]
            );
            unreadNotifications = Number(nRows[0]?.cnt) || 0;
            cartCount = Number(cRows[0]?.cnt) || 0;
        }

        return {
            type,
            location: {
                city: activeCity,
                service_available: cityCheck ? cityCheck.isAvailable : true,
                nearby_beauticians_count: nearbyBeauticiansCount,
                message: cityCheck && !cityCheck.isAvailable
                    ? `Coming soon! We are not available in '${city}' yet.`
                    : null
            },
            header_badges: {
                unread_notifications_count: unreadNotifications,
                cart_count: cartCount
            },
            service_categories: categories,
            banners: groupedBanners,
            category_services: categoryServices,
            nearby_services: nearbyServices
        };
    },

    // 3. Get active categories
    getCategories: async (city) => {
        let query = "SELECT id, name, image, sort_order FROM categories WHERE status = 'active'";
        const params = [];

        if (city) {
            query += " AND (target_cities LIKE ? OR target_cities IS NULL OR target_cities = '' OR target_cities = '[]')";
            params.push(`%${city}%`);
        }

        query += " ORDER BY sort_order ASC, name ASC";
        const [rows] = await Db_Pool.query(query, params);
        return rows;
    },

    // 4. Get services with filters (category, search, city, status, pagination)
    // Website logic: Jab `city` pass ho to us city ke active vendor ke `vendor_service_assignments`
    // (checkpoint ON: status='active') wale hi services dikhenge, aur `vendor_service_price_overrides`
    // ke custom price/duration/about/offer apply honge.
    getServices: async ({ category, city, search, status = "active", page = 1, limit = 20 }) => {
        const pageNum = Math.max(1, Number(page) || 1);
        const limitNum = Math.max(1, Number(limit) || 20);
        const offset = (pageNum - 1) * limitNum;

        let matchedCity = null;
        let vendorId = null;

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
                    services: []
                };
            }
            matchedCity = cityCheck.matchedCity;

            // Us city ka active vendor find karein
            const [vendorRows] = await Db_Pool.query(
                `SELECT id FROM vendors
                 WHERE LOWER(TRIM(city)) = LOWER(TRIM(?)) AND status = 'active'
                 ORDER BY id ASC
                 LIMIT 1`,
                [matchedCity]
            );
            vendorId = vendorRows[0]?.id || null;

            // Agar is city me koi active vendor assign nahi hai to koi service visible nahi hogi
            if (!vendorId) {
                return {
                    total: 0,
                    page: pageNum,
                    limit: limitNum,
                    totalPages: 0,
                    city: matchedCity,
                    service_available: true,
                    services: []
                };
            }
        }

        const whereClauses = [];
        const params = [];

        const normalizedStatus = String(status || "active").trim().toLowerCase();
        if (normalizedStatus === "inactive") {
            whereClauses.push("LOWER(s.status) = 'inactive'");
        } else if (normalizedStatus !== "all") {
            whereClauses.push("LOWER(s.status) = 'active'");
        }

        if (category) {
            whereClauses.push("s.category = ?");
            params.push(category);
        }

        if (search) {
            whereClauses.push("(s.name LIKE ? OR s.about LIKE ?)");
            params.push(`%${search}%`, `%${search}%`);
        }

        let fromSQL = "FROM services s";
        let selectFields = `
            s.id, s.name, s.price, s.price AS base_price, s.duration, s.category,
            s.about, s.included, s.experts, s.image,
            s.offer_percentage, s.offer_text, s.gst_percentage, s.status
        `;

        if (vendorId) {
            // Sirf CHECKPOINT SELECTED (vendor_service_assignments.status = 'active') services hi visible honge
            fromSQL = `
                FROM services s
                INNER JOIN vendor_service_assignments vsa
                    ON vsa.service_id = s.id AND vsa.vendor_id = ? AND vsa.status = 'active'
                LEFT JOIN vendor_service_price_overrides vspo
                    ON vspo.service_id = s.id AND vspo.vendor_id = ? AND vspo.status = 'active'
            `;
            selectFields = `
                s.id,
                s.name,
                COALESCE(vspo.price, s.price) AS price,
                s.price AS base_price,
                COALESCE(NULLIF(TRIM(vspo.duration), ''), s.duration) AS duration,
                s.category,
                COALESCE(NULLIF(TRIM(vspo.about), ''), s.about) AS about,
                COALESCE(NULLIF(TRIM(vspo.included), ''), s.included) AS included,
                COALESCE(NULLIF(TRIM(vspo.experts), ''), s.experts) AS experts,
                s.image,
                COALESCE(vspo.offer_percentage, s.offer_percentage) AS offer_percentage,
                COALESCE(NULLIF(TRIM(vspo.offer_text), ''), s.offer_text) AS offer_text,
                COALESCE(vspo.gst_percentage, s.gst_percentage) AS gst_percentage,
                s.status,
                1 AS is_vendor_assigned
            `;
        }

        const joinParams = vendorId ? [vendorId, vendorId] : [];
        const whereSQL = whereClauses.length > 0 ? "WHERE " + whereClauses.join(" AND ") : "";

        // Total count
        const countQuery = `SELECT COUNT(DISTINCT s.id) as total ${fromSQL} ${whereSQL}`;
        const [countResult] = await Db_Pool.query(
            countQuery,
            [...(vendorId ? [vendorId, vendorId] : []), ...params]
        );
        const total = countResult[0]?.total || 0;

        // Fetch paginated data
        const dataQuery = `
            SELECT ${selectFields}
            ${fromSQL}
            ${whereSQL}
            ORDER BY s.id ASC
            LIMIT ? OFFSET ?
        `;
        const [rows] = await Db_Pool.query(dataQuery, [...joinParams, ...params, limitNum, offset]);

        // Admin Panel ki `vendor_additional_charges` table se city/vendor ke active approved charges fetch karein
        const extraCharges = await CatalogModel.getAdditionalCharges(matchedCity, vendorId);

        return {
            total,
            page: pageNum,
            limit: limitNum,
            totalPages: Math.ceil(total / limitNum),
            ...(matchedCity ? { city: matchedCity, vendor_id: vendorId } : {}),
            additional_charges: extraCharges.charges,
            additional_charges_total: extraCharges.total,
            extra_charges_label: extraCharges.extra_label,
            services: rows.map(service => ({
                ...service,
                price: Number(service.price) || 0,
                base_price: Number(service.base_price) || 0,
                additional_charges: extraCharges.charges,
                additional_charges_total: extraCharges.total,
                extra_charges_label: extraCharges.extra_label,
                included_list: service.included ? service.included.split("\n").map(s => s.trim()).filter(Boolean) : [],
                experts_list: service.experts ? service.experts.split("\n").map(s => s.trim()).filter(Boolean) : []
            }))
        };
    },

    // Helper: Admin Panel ki `vendor_additional_charges` table se active & approved charges fetch karna
    getAdditionalCharges: async (city = null, vendorId = null) => {
        const cleanCity = city ? String(city).trim() : "";
        let resolvedVendorId = vendorId;

        if (!resolvedVendorId && cleanCity) {
            const [vRows] = await Db_Pool.query(
                `SELECT id FROM vendors
                 WHERE LOWER(TRIM(city)) = LOWER(TRIM(?)) AND status = 'active'
                 ORDER BY id ASC LIMIT 1`,
                [cleanCity]
            );
            resolvedVendorId = vRows[0]?.id || null;
        }

        const [chargeRows] = await Db_Pool.query(
            `SELECT id, vendor_id, name, description, amount, target_cities, target_vendor_ids, source_charge_id
             FROM vendor_additional_charges
             WHERE LOWER(status) = 'active' AND LOWER(approval_status) = 'approved'
             ORDER BY id ASC`
        );

        const parseJsonList = (val) => {
            if (!val) return [];
            try {
                const parsed = JSON.parse(val);
                return Array.isArray(parsed) ? parsed : [];
            } catch {
                return [];
            }
        };

        const cityLower = cleanCity.toLowerCase();
        const matched = chargeRows.filter(c => {
            const targetCities = parseJsonList(c.target_cities).map(x => String(x).trim().toLowerCase());
            const targetVendors = parseJsonList(c.target_vendor_ids).map(x => String(x).trim());

            if (!cleanCity) {
                return Number(c.vendor_id) === 0;
            }
            if (resolvedVendorId && Number(c.vendor_id) === Number(resolvedVendorId)) return true;
            if (targetCities.includes("all") || targetCities.includes(cityLower)) return true;
            if (resolvedVendorId && targetVendors.includes(String(resolvedVendorId))) return true;
            if (Number(c.vendor_id) === 0 && targetCities.length === 0 && targetVendors.length === 0) return true;
            return false;
        });

        // Deduplicate vendor-specific copies against their parent global row
        const overriddenSourceIds = new Set(
            matched.map(c => c.source_charge_id).filter(Boolean).map(Number)
        );
        const unique = matched.filter(c => !overriddenSourceIds.has(Number(c.id)));

        const charges = unique.map(c => {
            const amt = Math.round((Number(c.amount) || 0) * 100) / 100;
            return {
                id: c.id,
                name: c.name,
                description: c.description || "",
                amount: amt,
                label: `${c.name}: ₹${amt.toFixed(2)}`
            };
        });

        const total = Math.round(charges.reduce((sum, c) => sum + c.amount, 0) * 100) / 100;
        const extraLabel = total > 0 ? `+ ₹${total.toFixed(2)} extra` : null;

        return { charges, total, extra_label: extraLabel };
    },

    // 5. Get single service details by ID (optional city -> vendor override + additional charges)
    getServiceById: async (id, city = null) => {
        let vendorId = null;
        const cleanCity = city ? String(city).trim() : "";

        if (cleanCity) {
            const [vRows] = await Db_Pool.query(
                `SELECT id FROM vendors
                 WHERE LOWER(TRIM(city)) = LOWER(TRIM(?)) AND status = 'active'
                 ORDER BY id ASC LIMIT 1`,
                [cleanCity]
            );
            vendorId = vRows[0]?.id || null;
        }

        let rows;
        if (vendorId) {
            [rows] = await Db_Pool.query(
                `SELECT s.id,
                        s.name,
                        COALESCE(vspo.price, s.price) AS price,
                        s.price AS base_price,
                        COALESCE(NULLIF(TRIM(vspo.duration), ''), s.duration) AS duration,
                        s.category,
                        COALESCE(NULLIF(TRIM(vspo.about), ''), s.about) AS about,
                        COALESCE(NULLIF(TRIM(vspo.included), ''), s.included) AS included,
                        COALESCE(NULLIF(TRIM(vspo.experts), ''), s.experts) AS experts,
                        s.image,
                        COALESCE(vspo.offer_percentage, s.offer_percentage) AS offer_percentage,
                        COALESCE(NULLIF(TRIM(vspo.offer_text), ''), s.offer_text) AS offer_text,
                        COALESCE(vspo.gst_percentage, s.gst_percentage) AS gst_percentage,
                        s.status,
                        s.created_at
                 FROM services s
                 LEFT JOIN vendor_service_price_overrides vspo
                     ON vspo.service_id = s.id AND vspo.vendor_id = ? AND vspo.status = 'active'
                 WHERE s.id = ? AND s.status = 'active'
                 LIMIT 1`,
                [vendorId, id]
            );
        } else {
            [rows] = await Db_Pool.query(
                `SELECT id, name, price, price AS base_price, duration, category, about, included, experts, image,
                        offer_percentage, offer_text, gst_percentage, status, created_at
                 FROM services
                 WHERE id = ? AND status = 'active'
                 LIMIT 1`,
                [id]
            );
        }

        if (!rows || rows.length === 0) return null;

        const service = rows[0];
        const extraCharges = await CatalogModel.getAdditionalCharges(cleanCity || null, vendorId);

        return {
            ...service,
            price: Number(service.price) || 0,
            base_price: Number(service.base_price) || 0,
            additional_charges: extraCharges.charges,
            additional_charges_total: extraCharges.total,
            extra_charges_label: extraCharges.extra_label,
            included_list: service.included ? service.included.split("\n").map(s => s.trim()).filter(Boolean) : [],
            experts_list: service.experts ? service.experts.split("\n").map(s => s.trim()).filter(Boolean) : []
        };
    }
};

