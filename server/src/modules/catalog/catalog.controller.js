import { asyncHandler } from "../../utils/asyncHandler.js";
import { CatalogModel } from "../../models/catalog.model.js";
import jwt from "jsonwebtoken";

// ========================================================
// 0. HOME SCREEN API (GET /api/v1/home)
// Snapshot ke hisaab se: Service Categories, Banners (top/middle/bottom with redirect), 2 Services per Category, Nearby Services
// ========================================================
export const getHomeScreen = asyncHandler(async (req, res) => {
    const { city, type = "service" } = req.query;

    // Optional Bearer token decode karein taaki header ke notification & cart badge counts aa sakein
    let userId = null;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith("Bearer ")) {
        try {
            const decoded = jwt.verify(authHeader.split(" ")[1], process.env.JWT_SECRET);
            userId = decoded?.id || null;
        } catch {
            userId = null;
        }
    }

    const homeData = await CatalogModel.getHomeData({ city, type, userId });

    res.json({
        success: true,
        ...homeData
    });
});

// 1. Get operational cities
export const getCities = asyncHandler(async (req, res) => {
    try {
        const cities = await CatalogModel.getCities();
        res.json({
            success: true,
            count: cities.length,
            cities
        });
    } catch (error) {
        console.error("getCities Error:", error);
        res.status(500).json({ success: false, message: error.message });
    }
});

// 1b. Check if service/delivery is available in a specific city (GET /api/v1/cities/check?city=...)
export const checkCityAvailability = asyncHandler(async (req, res) => {
    const { city } = req.query;

    if (!city || !String(city).trim()) {
        return res.status(400).json({
            success: false,
            message: "city query parameter is required"
        });
    }

    const result = await CatalogModel.checkCityAvailability(city);

    if (!result.isAvailable) {
        return res.json({
            success: true,
            service_available: false,
            city: String(city).trim(),
            message: `Coming soon! We are not available in '${String(city).trim()}' yet.`,
            available_cities: result.availableCities
        });
    }

    res.json({
        success: true,
        service_available: true,
        city: result.matchedCity,
        message: `Services & products are available in ${result.matchedCity}!`,
        available_cities: result.availableCities
    });
});

// 2. Get homepage promotional banners
export const getBanners = asyncHandler(async (req, res) => {
    try {
        const { city } = req.query;
        const banners = await CatalogModel.getBanners(city);
        res.json({
            success: true,
            count: banners.length,
            banners
        });
    } catch (error) {
        console.error("getBanners Error:", error);
        res.status(500).json({ success: false, message: error.message });
    }
});

// 3. Get all service categories
export const getCategories = asyncHandler(async (req, res) => {
    try {
        const { city } = req.query;
        const categories = await CatalogModel.getCategories(city);
        res.json({
            success: true,
            count: categories.length,
            categories
        });
    } catch (error) {
        console.error("getCategories Error:", error);
        res.status(500).json({ success: false, message: error.message });
    }
});

// 4. Get services list (with category, city, search, pagination)
export const getServices = asyncHandler(async (req, res) => {
    try {
        const { category, city, search, status, page = 1, limit = 20 } = req.query;
        const result = await CatalogModel.getServices({ category, city, search, status, page, limit });
        res.json({
            success: true,
            ...result
        });
    } catch (error) {
        console.error("getServices Error:", error);
        res.status(500).json({ success: false, message: error.message });
    }
});

// 5. Get single service details by ID (optional ?city=Etawah)
export const getServiceById = asyncHandler(async (req, res) => {
    try {
        const { id } = req.params;
        const { city } = req.query;
        const service = await CatalogModel.getServiceById(id, city);

        if (!service) {
            return res.status(404).json({
                success: false,
                message: `Service with ID ${id} not found`
            });
        }

        res.json({
            success: true,
            service
        });
    } catch (error) {
        console.error("getServiceById Error:", error);
        res.status(500).json({ success: false, message: error.message });
    }
});

