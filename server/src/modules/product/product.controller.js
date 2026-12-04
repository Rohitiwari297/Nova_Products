import { asyncHandler } from "../../utils/asyncHandler.js";
import { ProductModel } from "../../models/products.model.js";

// 1. GET /api/v1/products (Search, Category & Pagination ke sath active products list)
export const getProducts = asyncHandler(async (req, res) => {
    try {
        const { search, category, page, limit } = req.query;
        const result = await ProductModel.getAllProducts({ search, category, page, limit });

        res.json({
            success: true,
            ...result
        });
    } catch (error) {
        console.error("getProducts Error:", error);
        res.status(500).json({ success: false, message: error.message });
    }
});

// 2. GET /api/v1/products/categories (Sabhi active product categories aur product count)
export const getProductCategories = asyncHandler(async (req, res) => {
    try {
        const categories = await ProductModel.getProductCategories();

        res.json({
            success: true,
            count: categories.length,
            categories
        });
    } catch (error) {
        console.error("getProductCategories Error:", error);
        res.status(500).json({ success: false, message: error.message });
    }
});

// 3. GET /api/v1/products/:id (Single product ki full details)
export const getProductById = asyncHandler(async (req, res) => {
    try {
        const { id } = req.params;
        const product = await ProductModel.getProductById(id);

        if (!product) {
            return res.status(404).json({
                success: false,
                message: `Product with ID ${id} not found`
            });
        }

        res.json({
            success: true,
            product
        });
    } catch (error) {
        console.error("getProductById Error:", error);
        res.status(500).json({ success: false, message: error.message });
    }
});
