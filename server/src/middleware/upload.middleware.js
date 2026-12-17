import multer from "multer";
import path from "path";
import fs from "fs";

const profileUploadDir = path.resolve("uploads/profiles");
fs.mkdirSync(profileUploadDir, { recursive: true });

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, profileUploadDir);
    },
    filename: (req, file, cb) => {
        const userId = req.user?.id || "user";
        const ext = path.extname(file.originalname || "").toLowerCase() || ".jpg";
        cb(null, `profile_${userId}_${Date.now()}${ext}`);
    }
});

const fileFilter = (req, file, cb) => {
    const allowedMimes = ["image/jpeg", "image/jpg", "image/png", "image/webp", "image/gif"];
    if (allowedMimes.includes((file.mimetype || "").toLowerCase())) {
        cb(null, true);
    } else {
        cb(new Error("Only image files (jpg, jpeg, png, webp, gif) are allowed"));
    }
};

const upload = multer({
    storage,
    fileFilter,
    limits: { fileSize: 10 * 1024 * 1024 } // 10 MB max
});

// Middleware: JSON aur multipart/form-data dono requests ko cleanly handle karta hai
export const uploadProfilePhoto = (req, res, next) => {
    const contentType = req.headers["content-type"] || "";
    if (!contentType.includes("multipart/form-data")) {
        return next();
    }

    upload.any()(req, res, (err) => {
        if (err) {
            return res.status(400).json({
                success: false,
                message: err.message || "File upload failed"
            });
        }
        next();
    });
};
