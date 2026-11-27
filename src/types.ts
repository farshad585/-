/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface Product {
  id: string;
  title: string;          // Persian Title
  englishTitle: string;   // English Subtitle
  description: string;    // Long description in Persian
  shortDescription: string;
  price: number;          // Price in Toman
  salePrice?: number;     // Sale price in Toman
  type: 'printed' | 'pdf' | 'audio' | 'course';
  category: 'books' | 'audiobooks' | 'courses' | 'tools';
  images: string[];       // Array of image placeholders or assets
  image?: string;         // Single image fallback
  stock: number;          // 0 means out of stock
  inStock?: boolean;      // Availability flag
  rating: number;         // Average rating
  reviewsCount: number;
  featured?: boolean;
  bestSeller?: boolean;
  newArrival?: boolean;
  tags: string[];
  pages?: number;         // For books
  duration?: string;      // For audiobooks / courses
  format?: string;        // e.g. "PDF", "MP3", "Hardcover"
  author: string;         // e.g. "Farshad" or "چهل دروازه"
  downloadUrl?: string;    // Direct downloadable file URL
  tableOfContents?: string[]; // Table of contents
  isPreOrder?: boolean;    // Pre-order item flag
  preOrderDeliveryDate?: string; // Pre-order expected delivery date (e.g. 'آذر ۱۴۰۵')
  isArchived?: boolean;    // Hidden/archived product flag for future restoration
  pricingVersion?: string; // Catalog pricing sync version
  [key: string]: any;
}

export interface Review {
  id: string;
  productId: string;
  authorName: string;
  rating: number;
  date: string;
  comment: string;
  verifiedPurchase: boolean;
}

export interface CartItem {
  product: Product;
  quantity: number;
  selectedFormat?: string; // pdf, printed, audio
  isPreOrder?: boolean;
  [key: string]: any;
}

export interface BlogArticle {
  id: string;
  title: string;
  excerpt: string;
  content: string; // Markdown or rich text
  image: string;
  category: string;
  date: string;
  author: string;
  readTime: string;
  slug: string;
  tags: string[];
}

export interface FAQItem {
  id: string;
  question: string;
  answer: string;
  category: 'general' | 'dreaming' | 'orders' | 'downloads';
}

export interface Order {
  id: string;
  date: string;
  status: 'pending' | 'processing' | 'shipped' | 'completed' | 'cancelled';
  isPreOrder?: boolean;
  preOrderDeliveryDate?: string;
  userEmail?: string;
  customerInfo?: any;
  items: {
    productId: string;
    title: string;
    quantity: number;
    price: number;
    type: Product['type'];
    isPreOrder?: boolean;
    format?: string;
  }[];
  subtotal?: number;
  discountAmount?: number;
  vatAmount?: number;
  shippingFee?: number;
  totalAmount: number;
  shippingAddress?: {
    fullName: string;
    phone: string;
    province: string;
    city: string;
    postalCode: string;
    address: string;
    email?: string;
  };
  trackingCode?: string;
  paymentGateway: 'card-to-card' | 'zarinpal' | 'idpay';
  couponUsed?: string;
  [key: string]: any;
}

export interface UserProfile {
  fullName: string;
  email: string;
  phone: string;
  province: string;
  city: string;
  postalCode: string;
  address: string;
  wishlist: string[]; // Product IDs
  recentlyViewed: string[]; // Product IDs
}
