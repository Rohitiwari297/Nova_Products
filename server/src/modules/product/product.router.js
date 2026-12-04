import express from "express";
import { getProducts, getProductCategories, getProductById } from "./product.controller.js";

const router = express.Router();

// 1. GET /api/v1/products - Sabhi retail products list karna
router.get("/", getProducts);

// 2. GET /api/v1/products/categories - Product categories list (/:id se pehle rakhna zaroori hai)
router.get("/categories", getProductCategories);

// 3. GET /api/v1/products/:id - Single product details
router.get("/:id", getProductById);

export default router;
