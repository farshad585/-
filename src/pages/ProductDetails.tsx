/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect } from 'react';
import { useApp } from '../context/AppContext';
import { PRODUCTS, REVIEWS } from '../data/products';
import { Product, Review } from '../types';
import SEO from '../components/SEO';
import ProductCard from '../components/ProductCard';
import ShimmerButton from '../components/ShimmerButton';
import ketabrahLogo from '../assets/images/ketabrah.png';
import { 
  Star, 
  ShoppingCart, 
  Heart, 
  Truck, 
  Clock, 
  BookOpen, 
  Lock, 
  ArrowLeft,
  ChevronRight,
  ZoomIn,
  MessageSquare,
  Sparkles,
  Info,
  Download,
  FileText,
  Loader2
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';

export default function ProductDetails() {
  const { 
    selectedProductId, 
    setSelectedProductId, 
    setCurrentPage,
    addToCart, 
    wishlist, 
    toggleWishlist,
    addToRecentlyViewed,
    products
  } = useApp();

  const [product, setProduct] = useState<Product | null>(null);
  const [activeTab, setActiveTab] = useState<'desc' | 'specs' | 'reviews'>('desc');
  const [isZoomOpen, setIsZoomOpen] = useState(false);
  const [selectedImageIndex, setSelectedImageIndex] = useState(0);
  const [notification, setNotification] = useState<string | null>(null);
  const [isAddingToCart, setIsAddingToCart] = useState(false);

  const handleAddToCartWithDelay = (customProd?: Product, formatLabel?: string) => {
    if (isAddingToCart || !product) return;
    setIsAddingToCart(true);
    setTimeout(() => {
      addToCart(customProd || product, 1, formatLabel || selectedFormat);
      setIsAddingToCart(false);
    }, 950);
  };
  
  // Variations Selector State
  const [selectedFormat, setSelectedFormat] = useState<string>('');
  const [selectedVipConsultation, setSelectedVipConsultation] = useState<'none' | '30days' | '60days' | '90days'>('none');
  
  // Shipping calculator
  const [selectedProvince, setSelectedProvince] = useState('tehran');
  const [shippingCost, setShippingCost] = useState<number>(25000);

  // New review form
  const [reviewName, setReviewName] = useState('');
  const [reviewComment, setReviewComment] = useState('');
  const [reviewRating, setReviewRating] = useState(5);
  const [localReviews, setLocalReviews] = useState<Review[]>([]);

  // Find product by selected ID
  useEffect(() => {
    if (selectedProductId) {
      const found = (products || PRODUCTS).find((p) => p.id === selectedProductId);
      if (found) {
        setProduct(found);
        setSelectedImageIndex(0);
        addToRecentlyViewed(found.id);
        // Default format based on type
        const defaultFormatLabel = 
          found.type === 'pdf' ? 'کتاب الکترونیکی PDF' : 
          found.type === 'audio' ? 'کتاب صوتی MP3' : 
          found.type === 'course' ? 'دوره ویدیویی آنلاین' : 
          (found.id === '45322' || found.id === '45329' || found.id === '45363') ? 'کیفیت معمولی' :
          (found.format || 'نسخه فیزیکی چاپی');
        setSelectedFormat(defaultFormatLabel);
        setSelectedVipConsultation('none');
      }
    }
  }, [selectedProductId, products]);

  // Load reviews on product load
  useEffect(() => {
    if (product) {
      const prodReviews = REVIEWS.filter((r) => r.productId === product.id);
      setLocalReviews(prodReviews);
    }
  }, [product]);

  // Handle shipping calc
  const handleProvinceChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const prov = e.target.value;
    setSelectedProvince(prov);
    
    const price = product ? (product.salePrice || product.price) : 0;
    if (price >= 500000 || product?.type === 'pdf' || product?.type === 'audio' || product?.type === 'course') {
      setShippingCost(0); // Free delivery for digital or over 500,000 Toman
    } else {
      setShippingCost(prov === 'tehran' ? 25000 : 38000);
    }
  };

  // Submit Review Form
  const handleReviewSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewName || !reviewComment) return;

    const newReview: Review = {
      id: 'rev-local-' + Date.now(),
      productId: product!.id,
      authorName: reviewName,
      rating: reviewRating,
      date: new Date().toLocaleDateString('fa-IR'),
      comment: reviewComment,
      verifiedPurchase: true
    };

    setLocalReviews((prev) => [newReview, ...prev]);
    setReviewName('');
    setReviewComment('');
    setNotification('سپاس از نظر ارزشمند شما! دیدگاه شما پس از تایید مدیر وب‌سایت نمایش داده خواهد شد.');
    setTimeout(() => setNotification(null), 5000);
  };

  if (!product) {
    return (
      <div className="h-96 max-w-7xl mx-auto flex flex-col items-center justify-center gap-4 text-center">
        <p className="text-gray-400">در حال بارگذاری اطلاعات محصول...</p>
        <button onClick={() => setSelectedProductId('45322')} className="text-gold-400 font-bold underline">
          مشاهده محصول نمونه
        </button>
      </div>
    );
  }

  const isWishlisted = wishlist.includes(product.id);

  // Calculate dynamic price based on print quality or format selection
  const getQualityPricing = () => {
    if (product.stock === 0 && !product.isPreOrder && product.id !== '45363') {
      return { originalPrice: 0, finalPrice: 0, discountPercent: 0 };
    }

    if (product.id === '45363') { // 4-volume set (Pre-order)
      let basePrice = 3900000;
      let finalP = 3510000;
      if (selectedFormat.includes('تمام رنگی')) {
        basePrice = 4400000;
        finalP = 3960000;
      }
      return { originalPrice: basePrice, finalPrice: finalP, discountPercent: 10 };
    }

    if (product.id === '45398') { // Standalone VIP Consultation product
      let vipFee = 12900000;
      let vipSale = 11610000;
      if (selectedVipConsultation === '60days') {
        vipFee = 18900000;
        vipSale = 17010000;
      }
      if (selectedVipConsultation === '90days') {
        vipFee = 24900000;
        vipSale = 22410000;
      }
      return { originalPrice: vipFee, finalPrice: vipSale, discountPercent: 10 };
    }

    if (product.id === '45322') { // Farasouy Reality
      if (selectedFormat.includes('بالک سبک')) {
        return { originalPrice: 799000, finalPrice: 639200, discountPercent: 20 };
      }
      if (selectedFormat.includes('تمام رنگی')) {
        return { originalPrice: 999000, finalPrice: 799200, discountPercent: 20 };
      }
      return { originalPrice: 599000, finalPrice: 479200, discountPercent: 20 };
    }

    if (product.id === '45329') { // Creator of Dreams
      if (selectedFormat.includes('تمام رنگی')) {
        return { originalPrice: 899000, finalPrice: 719200, discountPercent: 20 };
      }
      return { originalPrice: 559000, finalPrice: 447200, discountPercent: 20 };
    }

    const orig = product.price;
    const finalP = product.salePrice || product.price;
    const disc = orig > finalP ? Math.round(((orig - finalP) / orig) * 100) : 0;
    return { originalPrice: orig, finalPrice: finalP, discountPercent: disc };
  };

  const { originalPrice, finalPrice, discountPercent } = getQualityPricing();
  const finalTomanPrice = finalPrice;

  // Related products
  const relatedProducts = (products || PRODUCTS).filter(
    (p) => p.category === product.category && p.id !== product.id
  ).slice(0, 4);

  return (
    <>
      <SEO 
        title={product.title} 
        description={product.shortDescription}
        ogType="product"
        ogImage={product.images[0]}
        schema={{
          '@type': 'Product',
          'name': product.title,
          'image': product.images[0],
          'description': product.shortDescription,
          'sku': product.id,
          'offers': {
            '@type': 'Offer',
            'price': finalTomanPrice,
            'priceCurrency': 'IRR',
            'availability': product.stock > 0 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock'
          }
        }}
      />

      {/* Premium custom floating notification */}
      <AnimatePresence>
        {notification && (
          <motion.div
            initial={{ opacity: 0, y: -20, x: '-50%' }}
            animate={{ opacity: 1, y: 0, x: '-50%' }}
            exit={{ opacity: 0, y: -20, x: '-50%' }}
            className="fixed top-24 left-1/2 -translate-x-1/2 z-50 bg-white border-2 border-indigo-500 p-4 rounded-2xl shadow-xl text-xs text-indigo-950 flex items-center gap-3 max-w-md w-11/12 justify-center font-bold text-center"
          >
            <Sparkles size={16} className="text-indigo-600 shrink-0" />
            <span>{notification}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Breadcrumbs */}
      <section className="max-w-7xl mx-auto px-4 py-6">
        <div className="flex items-center gap-2 text-[11px] text-slate-500 font-mono">
          <button type="button" className="cursor-pointer hover:text-indigo-600 transition-colors" onClick={() => setCurrentPage('home')}>خانه</button>
          <span>/</span>
          <button type="button" className="cursor-pointer hover:text-indigo-600 transition-colors" onClick={() => setCurrentPage('shop')}>فروشگاه آثار</button>
          <span>/</span>
          <span className="text-indigo-600 font-bold">{product.title}</span>
        </div>
      </section>

      {/* Main product structure */}
      <section className="max-w-7xl mx-auto px-4 grid grid-cols-1 lg:grid-cols-12 gap-12 mb-20">
        
        {/* Left Column: Image Gallery (Span 5) */}
        <div className="lg:col-span-5 space-y-4">
          <div 
            onClick={() => setIsZoomOpen(true)}
            className="aspect-3/4 rounded-3xl overflow-hidden bg-slate-100 border border-indigo-100 shadow-sm relative group cursor-zoom-in"
          >
            <img 
              src={product.images[selectedImageIndex] || product.images[0]} 
              alt={product.title} 
              className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-102"
              referrerPolicy="no-referrer"
            />
            <div className="absolute bottom-4 left-4 p-2.5 bg-slate-900/80 rounded-full text-white flex items-center justify-center backdrop-blur-xs">
              <ZoomIn size={16} />
            </div>
          </div>

          {/* Thumbnail Gallery for Multiple Images */}
          {product.images && product.images.length > 1 && (
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 overflow-x-auto pb-2 scrollbar-thin">
                {product.images.map((imgUrl, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setSelectedImageIndex(idx)}
                    className={`shrink-0 w-16 h-20 rounded-xl overflow-hidden border-2 transition-all cursor-pointer ${
                      selectedImageIndex === idx
                        ? 'border-indigo-600 scale-105 shadow-md'
                        : 'border-slate-200 opacity-70 hover:opacity-100'
                    }`}
                  >
                    <img
                      src={imgUrl}
                      alt={`${product.title} - تصویر ${idx + 1}`}
                      className="w-full h-full object-cover"
                      referrerPolicy="no-referrer"
                    />
                  </button>
                ))}
              </div>
              <p className="text-[10px] text-center text-slate-400">
                گالری {product.images.length} تصویر واقعی محصول (کلیک جهت مشاهده)
              </p>
            </div>
          )}

          <p className="text-[10px] text-center text-slate-400">برای بزرگنمایی تصویر روی آن کلیک کنید</p>
        </div>

        {/* Right Column: Title, Short desc, Variations, CTAs (Span 7) */}
        <div className="lg:col-span-7 space-y-6">
          <div className="space-y-2">
            <span className="text-xs bg-indigo-50 text-indigo-700 border border-indigo-200 px-3 py-1 rounded-full w-fit block font-bold">
              {product.id === '45398' ? 'خدمت مشاوره و همراهی اختصاصی VIP' : product.type === 'printed' ? 'محصول فیزیکی گرانبها' : 'محصول دیجیتال با دسترسی آنی'}
            </span>
            <h1 className="text-2xl md:text-3xl font-black text-slate-900 leading-normal">{product.title}</h1>
            <p dir="ltr" className="text-xs font-mono text-slate-400 uppercase tracking-widest text-right">{product.englishTitle}</p>
          </div>

          {/* Rating stars */}
          <div className="flex items-center gap-3">
            <div className="flex gap-1">
              {[...Array(5)].map((_, i) => (
                <Star 
                  key={i} 
                  size={15} 
                  className={i < Math.round(product.rating) ? 'fill-amber-400 text-amber-400' : 'text-slate-300'} 
                />
              ))}
            </div>
            <span className="text-xs text-slate-500 font-medium">
              {product.rating.toLocaleString('fa-IR')} از ۵ ({localReviews.length.toLocaleString('fa-IR')} نظر ثبت شده)
            </span>
          </div>

          <p className="text-xs text-slate-700 leading-relaxed bg-white border border-indigo-100 p-4 rounded-2xl shadow-xs">
            {product.shortDescription}
          </p>

          {/* Pricing & Stock Status Box */}
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-4 bg-gradient-to-r from-blue-50 to-indigo-50 border border-indigo-100 rounded-2xl p-4 shadow-xs">
              <div className="flex flex-col">
                {product.stock === 0 && !product.isPreOrder && product.id !== '45363' ? (
                  <span className="text-lg font-black text-slate-500 font-sans">
                    ناموجود
                  </span>
                ) : originalPrice > finalPrice ? (
                  <>
                    <span className="text-xs text-slate-400 line-through font-mono">
                      {originalPrice === 0 ? '۰ تومان' : originalPrice.toLocaleString('fa-IR') + ' تومان'}
                    </span>
                    <span className="text-lg font-black text-indigo-900 font-sans">
                      {finalPrice.toLocaleString('fa-IR') + ' تومان'}
                    </span>
                  </>
                ) : (
                  <span className="text-lg font-black text-slate-900 font-sans">
                    {finalPrice === 0 && product.type === 'pdf' && product.downloadUrl
                      ? 'رایگان' 
                      : (finalPrice || 3900000).toLocaleString('fa-IR') + ' تومان'}
                  </span>
                )}
              </div>
              {(product.stock > 0 || product.isPreOrder || product.id === '45363') && discountPercent > 0 && (
                <span className="bg-slate-900 text-amber-300 border border-amber-400/50 text-[10px] font-black px-3 py-1 rounded-full shadow-xs">
                  {discountPercent.toLocaleString('fa-IR')}٪ تخفیف بلک‌فرایدی
                </span>
              )}
            </div>

            {/* Inventory / Stock Status Badge */}
            {product.id === '45398' ? (
              <div className="flex items-center gap-2 bg-purple-50 text-purple-950 border border-purple-200 px-3.5 py-3 rounded-2xl text-xs font-bold shadow-xs">
                <Sparkles size={15} className="text-purple-600 animate-pulse" />
                <span>ظرفیت پذیرش:</span>
                <span className="text-purple-700 font-black">پذیرش فعال ماه جاری</span>
              </div>
            ) : product.isPreOrder || product.id === '45363' ? (
              <div className="flex items-center gap-2 bg-gradient-to-r from-amber-50 to-orange-50 text-amber-950 border border-amber-300 px-3.5 py-3 rounded-2xl text-xs font-bold shadow-xs">
                <span className="relative flex h-2.5 w-2.5 shrink-0">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-amber-500"></span>
                </span>
                <span>وضعیت محصول:</span>
                <span className="text-amber-800 font-black">پیش‌فروش چاپ جدید</span>
              </div>
            ) : product.stock > 0 ? (
              <div className="flex items-center gap-2 bg-emerald-50/90 text-emerald-950 border border-emerald-200 px-3.5 py-3 rounded-2xl text-xs font-bold shadow-xs">
                <span className="relative flex h-2.5 w-2.5 shrink-0">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500"></span>
                </span>
                <span>وضعیت موجودی انبار:</span>
                <span className="text-emerald-700 font-black">
                  {product.stock.toLocaleString('fa-IR')} عدد موجود
                </span>
              </div>
            ) : (
              <div className="flex items-center gap-2 bg-rose-50 text-rose-950 border border-rose-200 px-3.5 py-3 rounded-2xl text-xs font-bold shadow-xs">
                <span className="h-2.5 w-2.5 rounded-full bg-rose-500 shrink-0"></span>
                <span>وضعیت موجودی انبار:</span>
                <span className="text-rose-600 font-black">ناموجود در انبار</span>
              </div>
            )}
          </div>

          {/* Pre-Order Information & Special Offer Modules */}
          {(product.isPreOrder || product.id === '45363') && (
            <div className="space-y-3.5 pt-1">
              {/* Delivery notice */}
              <div className="bg-gradient-to-br from-amber-50/95 via-orange-50/50 to-amber-50/95 border-2 border-amber-300 rounded-2xl p-4.5 space-y-2 text-right shadow-xs">
                <div className="flex items-center gap-2 text-amber-950 font-black text-sm">
                  <span className="text-lg">📦</span>
                  <span>تحویل چاپ جدید: فروردین ماه ۱۴۰۶</span>
                </div>
                <p className="text-xs text-amber-950 font-medium leading-relaxed">
                  نسخه فیزیکی این مجموعه در حال حاضر موجود نیست. با ثبت پیش‌خرید، سفارش شما در اولویت چاپ جدید قرار می‌گیرد و فروردین ماه ۱۴۰۶ برای شما ارسال خواهد شد.
                </p>
              </div>

              {/* Special Gift Box */}
              <div className="bg-gradient-to-br from-indigo-50/90 via-purple-50/60 to-blue-50/90 border-2 border-indigo-200 rounded-2xl p-4.5 space-y-2 text-right shadow-xs">
                <div className="flex items-center gap-2 text-indigo-950 font-black text-sm">
                  <span className="text-lg">🎁</span>
                  <span>هدیه ویژه پیش‌خرید:</span>
                </div>
                <p className="text-xs text-slate-800 leading-relaxed font-medium">
                  به عنوان هدیه همراهی، به خریداران این مرحله، <strong className="text-indigo-700 font-extrabold">تخفیف ویژه ۵۰٪ برای خرید دوره‌های صوتی چهل دروازه</strong> تعلق می‌گیرد.
                </p>
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  (اطلاعات دسترسی به هدیه پس از ثبت سفارش در اختیار شما قرار خواهد گرفت.)
                </p>
              </div>

              {/* Deadline & Limit Info Box */}
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-1.5 text-right">
                <div className="flex items-center gap-2 text-slate-900 font-bold text-xs">
                  <span className="text-base">⏳</span>
                  <span>مهلت پیش‌خرید این مرحله: تا پایان دی ماه ۱۴۰۵</span>
                </div>
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  ظرفیت چاپ این مرحله محدود است و اولویت ارسال با خریدارانی است که زودتر سفارش خود را نهایی کنند.
                </p>
              </div>
            </div>
          )}

          {/* Product variations / Print Quality selector */}
          {product.id !== '45398' && (
            <div className="space-y-3">
              <span className="block text-xs font-bold text-slate-900">
                {(product.id === '45322' || product.id === '45329' || product.id === '45363') ? 'انتخاب کیفیت چاپ:' : 'فرمت و مشخصات محصول:'}
              </span>
              <div className="flex flex-wrap gap-3">
                {product.id === '45363' ? (
                  <>
                    {/* Quality 1: معمولی */}
                    <button 
                      type="button"
                      onClick={() => setSelectedFormat('کیفیت معمولی')}
                      className={`px-4 py-3 rounded-2xl border text-xs transition-all text-right flex-1 min-w-[140px] ${
                        selectedFormat.includes('معمولی')
                          ? 'border-indigo-600 bg-indigo-50/80 text-indigo-950 font-bold shadow-xs ring-2 ring-indigo-500/20'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300'
                      }`}
                    >
                      <span className="block font-bold">کیفیت معمولی</span>
                      <span className="text-[10px] text-slate-500 mt-1 block">چاپ استاندارد کاغذ سوئدی (۴ جلد)</span>
                      <span className="text-[11px] text-indigo-700 font-black mt-1.5 block">۳,۵۱۰,۰۰۰ تومان</span>
                    </button>

                    {/* Quality 2: تمام رنگی */}
                    <button 
                      type="button"
                      onClick={() => setSelectedFormat('کیفیت تمام رنگی')}
                      className={`px-4 py-3 rounded-2xl border text-xs transition-all text-right flex-1 min-w-[140px] ${
                        selectedFormat.includes('تمام رنگی')
                          ? 'border-indigo-600 bg-indigo-50/80 text-indigo-950 font-bold shadow-xs ring-2 ring-indigo-500/20'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300'
                      }`}
                    >
                      <span className="block font-bold">کیفیت تمام رنگی</span>
                      <span className="text-[10px] text-slate-500 mt-1 block">چاپ تمام‌رنگی ویژه نفیس (۴ جلد)</span>
                      <span className="text-[11px] text-indigo-700 font-black mt-1.5 block">۳,۹۶۰,۰۰۰ تومان</span>
                    </button>
                  </>
                ) : product.id === '45322' ? (
                  <>
                    {/* Quality 1: معمولی */}
                    <button 
                      type="button"
                      onClick={() => setSelectedFormat('کیفیت معمولی')}
                      className={`px-4 py-3 rounded-2xl border text-xs transition-all text-right flex-1 min-w-[130px] ${
                        selectedFormat.includes('معمولی')
                          ? 'border-indigo-600 bg-indigo-50/80 text-indigo-950 font-bold shadow-xs ring-2 ring-indigo-500/20'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300'
                      }`}
                    >
                      <span className="block font-bold">کیفیت معمولی</span>
                      <span className="text-[10px] text-slate-500 mt-1 block">چاپ استاندارد کاغذ سوئدی</span>
                      <span className="text-[11px] text-indigo-700 font-black mt-1.5 block">۴۷۹,۲۰۰ تومان</span>
                    </button>

                    {/* Quality Bulk for 45322 */}
                    <button 
                      type="button"
                      onClick={() => setSelectedFormat('کیفیت بالک سبک')}
                      className={`px-4 py-3 rounded-2xl border text-xs transition-all text-right flex-1 min-w-[130px] ${
                        selectedFormat.includes('بالک سبک')
                          ? 'border-indigo-600 bg-indigo-50/80 text-indigo-950 font-bold shadow-xs ring-2 ring-indigo-500/20'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300'
                      }`}
                    >
                      <span className="block font-bold">کیفیت بالک سبک</span>
                      <span className="text-[10px] text-slate-500 mt-1 block">کاغذ بالک سبک درجه یک</span>
                      <span className="text-[11px] text-indigo-700 font-black mt-1.5 block">۶۳۹,۲۰۰ تومان</span>
                    </button>

                    {/* Quality 2: تمام رنگی */}
                    <button 
                      type="button"
                      onClick={() => setSelectedFormat('کیفیت تمام رنگی')}
                      className={`px-4 py-3 rounded-2xl border text-xs transition-all text-right flex-1 min-w-[130px] ${
                        selectedFormat.includes('تمام رنگی')
                          ? 'border-indigo-600 bg-indigo-50/80 text-indigo-950 font-bold shadow-xs ring-2 ring-indigo-500/20'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300'
                      }`}
                    >
                      <span className="block font-bold">کیفیت تمام رنگی</span>
                      <span className="text-[10px] text-slate-500 mt-1 block">چاپ تمام‌رنگی ویژه نفیس</span>
                      <span className="text-[11px] text-indigo-700 font-black mt-1.5 block">۷۹۹,۲۰۰ تومان</span>
                    </button>
                  </>
                ) : product.id === '45329' ? (
                  <>
                    {/* Quality 1: معمولی */}
                    <button 
                      type="button"
                      onClick={() => setSelectedFormat('کیفیت معمولی')}
                      className={`px-4 py-3 rounded-2xl border text-xs transition-all text-right flex-1 min-w-[140px] ${
                        selectedFormat.includes('معمولی')
                          ? 'border-indigo-600 bg-indigo-50/80 text-indigo-950 font-bold shadow-xs ring-2 ring-indigo-500/20'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300'
                      }`}
                    >
                      <span className="block font-bold">کیفیت معمولی</span>
                      <span className="text-[10px] text-slate-500 mt-1 block">چاپ استاندارد کاغذ سوئدی</span>
                      <span className="text-[11px] text-indigo-700 font-black mt-1.5 block">۴۴۷,۲۰۰ تومان</span>
                    </button>

                    {/* Quality 2: تمام رنگی */}
                    <button 
                      type="button"
                      onClick={() => setSelectedFormat('کیفیت تمام رنگی')}
                      className={`px-4 py-3 rounded-2xl border text-xs transition-all text-right flex-1 min-w-[140px] ${
                        selectedFormat.includes('تمام رنگی')
                          ? 'border-indigo-600 bg-indigo-50/80 text-indigo-950 font-bold shadow-xs ring-2 ring-indigo-500/20'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300'
                      }`}
                    >
                      <span className="block font-bold">کیفیت تمام رنگی</span>
                      <span className="text-[10px] text-slate-500 mt-1 block">چاپ تمام‌رنگی ویژه نفیس</span>
                      <span className="text-[11px] text-indigo-700 font-black mt-1.5 block">۷۱۹,۲۰۰ تومان</span>
                    </button>
                  </>
                ) : (
                  <div className="px-4 py-3 rounded-2xl border border-indigo-200 bg-indigo-50/50 text-indigo-950 text-xs font-semibold w-full text-right">
                    <span className="block font-bold">
                      {product.type === 'printed'
                        ? (product.id === '45363' ? 'مجموعه ۴ جلدی کامل (کاغذ سوئدی سبک)' : (product.format || 'نسخه فیزیکی چاپی'))
                        : (selectedFormat || product.format || 'محصول دیجیتال')}
                    </span>
                    <span className="text-[10px] text-slate-500 mt-1 block">
                      {product.type === 'printed'
                        ? (product.id === '45363' ? 'چاپ استاندارد کاغذ بالکی سوئدی (پیش‌فروش دوره ۴ جلدی)' : `چاپ باکیفیت استاندارد کاغذ سوئدی${product.pages ? ` - ${product.pages.toLocaleString('fa-IR')} صفحه` : ''}`)
                        : 'غیرقابل تغییر (دسترسی دیجیتال آنی پس از ثبت)'}
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Standalone VIP Consultation Options for product 45398 */}
          {product.id === '45398' && (
            <div className="space-y-4 p-4.5 rounded-2xl bg-gradient-to-br from-amber-50 to-indigo-50 border border-amber-300 shadow-xs">
              <div className="flex items-center gap-2">
                <Sparkles size={18} className="text-amber-600 shrink-0 animate-bounce" />
                <span className="block text-xs font-black text-slate-900">
                  انتخاب پلن مشاوره VIP:
                </span>
              </div>
              <p className="text-[11px] text-slate-600 leading-relaxed">
                ارتباط مستقیم و روزانه با فرشاد میرشکاری در تلگرام جهت تحلیل رویاها و راهنمایی کامل گام‌به‌گام.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <button
                  type="button"
                  onClick={() => setSelectedVipConsultation('30days')}
                  className={`p-3 rounded-xl border text-xs transition-all text-right ${
                    selectedVipConsultation === '30days' || selectedVipConsultation === 'none'
                      ? 'border-indigo-600 bg-white text-indigo-950 font-extrabold shadow-sm ring-2 ring-indigo-500/30'
                      : 'border-slate-200 bg-white/70 text-slate-700 hover:border-indigo-300'
                  }`}
                >
                  <span className="block font-bold inline-flex items-center gap-1">
                    <span>مشاوره</span>
                    <span className="font-sans font-bold">VIP</span>
                    <span>۳۰ روزه</span>
                  </span>
                  <span className="text-[10px] text-slate-400 line-through font-mono mt-1 block">۱۲,۹۰۰,۰۰۰ تومان</span>
                  <span className="text-[11px] text-indigo-700 font-black block">۱۱,۶۱۰,۰۰۰ تومان</span>
                </button>

                <button
                  type="button"
                  onClick={() => setSelectedVipConsultation('60days')}
                  className={`p-3 rounded-xl border text-xs transition-all text-right ${
                    selectedVipConsultation === '60days'
                      ? 'border-indigo-600 bg-white text-indigo-950 font-extrabold shadow-sm ring-2 ring-indigo-500/30'
                      : 'border-slate-200 bg-white/70 text-slate-700 hover:border-indigo-300'
                  }`}
                >
                  <span className="block font-bold inline-flex items-center gap-1">
                    <span>مشاوره</span>
                    <span className="font-sans font-bold">VIP</span>
                    <span>۶۰ روزه</span>
                  </span>
                  <span className="text-[10px] text-slate-400 line-through font-mono mt-1 block">۱۸,۹۰۰,۰۰۰ تومان</span>
                  <span className="text-[11px] text-indigo-700 font-black block">۱۷,۰۱۰,۰۰۰ تومان</span>
                </button>

                <button
                  type="button"
                  onClick={() => setSelectedVipConsultation('90days')}
                  className={`p-3 rounded-xl border text-xs transition-all text-right ${
                    selectedVipConsultation === '90days'
                      ? 'border-indigo-600 bg-white text-indigo-950 font-extrabold shadow-sm ring-2 ring-indigo-500/30'
                      : 'border-slate-200 bg-white/70 text-slate-700 hover:border-indigo-300'
                  }`}
                >
                  <span className="block font-bold inline-flex items-center gap-1">
                    <span>مشاوره</span>
                    <span className="font-sans font-bold">VIP</span>
                    <span>۹۰ روزه</span>
                  </span>
                  <span className="text-[10px] text-slate-400 line-through font-mono mt-1 block">۲۴,۹۰۰,۰۰۰ تومان</span>
                  <span className="text-[11px] text-indigo-700 font-black block">۲۲,۴۱۰,۰۰۰ تومان</span>
                </button>
              </div>
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex flex-col sm:flex-row gap-4 pt-4 border-t border-slate-200">
            {product.downloadUrl ? (
              <a
                href={product.downloadUrl}
                download
                id="details-direct-download-btn"
                className="flex-1 bg-emerald-600 hover:bg-emerald-700 active:scale-98 transition-all text-white font-bold text-xs py-4 rounded-xl flex items-center justify-center gap-2 shadow-md cursor-pointer"
              >
                <Download size={18} />
                <span>دانلود مستقیم فایل PDF کتاب</span>
              </a>
            ) : (product.isPreOrder || product.id === '45363') ? (
              <ShimmerButton
                id="details-preorder-btn"
                disabled={isAddingToCart}
                onClick={() => {
                  const customProduct: typeof product = {
                    ...product,
                    price: originalPrice,
                    salePrice: finalPrice,
                    isPreOrder: true
                  };
                  const finalFormatLabel = `${selectedFormat || 'کیفیت معمولی'} (پیش‌فروش چاپ جدید - ارسال: فروردین ماه ۱۴۰۶)`;
                  handleAddToCartWithDelay(customProduct, finalFormatLabel);
                }}
                className="flex-1 py-4 text-xs font-black shadow-md"
              >
                {isAddingToCart ? (
                  <>
                    <Loader2 size={18} className="animate-spin text-white" />
                    <span>در حال ثبت پیش‌خرید...</span>
                  </>
                ) : (
                  <>
                    <Sparkles size={16} />
                    <span>پیش‌خرید چاپ جدید</span>
                  </>
                )}
              </ShimmerButton>
            ) : product.stock > 0 ? (
              <ShimmerButton
                id="details-add-to-cart-btn"
                disabled={isAddingToCart}
                onClick={() => {
                  const customProduct: typeof product = {
                    ...product,
                    price: originalPrice,
                    salePrice: finalPrice
                  };

                  let finalFormatLabel = selectedFormat;

                  if (product.id === '45398') {
                    const durationStr = selectedVipConsultation === '60days' ? '۶۰روزه' : selectedVipConsultation === '90days' ? '۹۰روزه' : '۳۰روزه';
                    finalFormatLabel = `مشاوره VIP با فرشاد میرشکاری (${durationStr} - چت تلگرام)`;
                  }

                  handleAddToCartWithDelay(customProduct, finalFormatLabel);
                }}
                className="flex-1 py-4 text-xs"
              >
                {isAddingToCart ? (
                  <>
                    <Loader2 size={18} className="animate-spin text-white" />
                    <span>در حال افزودن به سبد...</span>
                  </>
                ) : (
                  <>
                    <ShoppingCart size={16} />
                    <span>افزودن این محصول به سبد خرید</span>
                  </>
                )}
              </ShimmerButton>
            ) : (
              <button className="flex-1 bg-slate-100 text-slate-400 font-bold text-xs py-4 rounded-xl cursor-not-allowed">
                در حال حاضر ناموجود است
              </button>
            )}

            {product.downloadUrl && (
              <button
                id="details-add-to-cart-btn-secondary"
                disabled={isAddingToCart}
                onClick={() => {
                  handleAddToCartWithDelay(product, selectedFormat);
                }}
                className="px-4 py-4 rounded-xl border border-indigo-200 hover:border-indigo-400 bg-indigo-50/50 text-indigo-950 font-bold text-xs flex items-center justify-center gap-2 disabled:opacity-80 cursor-pointer"
              >
                {isAddingToCart ? (
                  <Loader2 size={16} className="animate-spin text-indigo-600" />
                ) : (
                  <ShoppingCart size={16} />
                )}
                <span>افزودن به سبد</span>
              </button>
            )}

            <button
              id="details-wishlist-toggle"
              onClick={() => toggleWishlist(product.id)}
              className={`px-5 py-4 rounded-xl border transition-all flex items-center justify-center gap-2 text-xs font-medium ${
                isWishlisted
                  ? 'border-purple-300 bg-purple-50 text-purple-700 font-bold'
                  : 'border-slate-200 hover:border-indigo-300 bg-white text-slate-700'
              }`}
            >
              <Heart size={16} className={isWishlisted ? 'fill-purple-600 text-purple-600' : ''} />
              <span>{isWishlisted ? 'در لیست علاقه‌مندی‌ها' : 'افزودن به علاقه‌مندی‌ها'}</span>
            </button>
          </div>

          {/* Direct Link to Digital Version on Ketabrah for Printed Books (Except Daneshkhand and Cheshmhayam) */}
          {product.type === 'printed' && 
           product.id !== '45376' && 
           product.id !== '45378' && 
           !product.title.includes('دانشخند') && 
           !product.title.includes('چشمهایم') && 
           !product.title.includes('چشم‌هایم') && (
            <div className="pt-2">
              <a
                href="https://www.ketabrah.ir/go/a18260"
                target="_blank"
                rel="noopener noreferrer"
                id="details-ketabrah-digital-btn"
                className="w-full bg-gradient-to-r from-amber-500/10 via-orange-500/10 to-amber-500/10 hover:from-amber-500/20 hover:via-orange-500/20 hover:to-amber-500/20 border-2 border-amber-400/80 hover:border-amber-500 text-slate-900 font-extrabold text-xs sm:text-sm py-3.5 px-4 rounded-xl flex items-center justify-between transition-all active:scale-[0.99] shadow-xs group cursor-pointer"
              >
                <div className="flex items-center gap-3">
                  <img
                    src={ketabrahLogo}
                    alt="کتابراه"
                    className="w-7 h-7 rounded-lg object-contain bg-white shadow-2xs border border-amber-300 group-hover:scale-105 transition-transform"
                  />
                  <span className="font-black text-slate-900 group-hover:text-amber-950 transition-colors">
                    دانلود نسخه دیجیتال
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-xs text-amber-900 font-bold bg-amber-200/80 group-hover:bg-amber-300/80 px-3 py-1.5 rounded-lg transition-colors">
                  <span>کتابراه</span>
                  <ArrowLeft size={14} className="group-hover:-translate-x-0.5 transition-transform" />
                </div>
              </a>
            </div>
          )}

        </div>

      </section>

      {/* Product Details Tabs (Description, Specifications, Reviews) */}
      <section className="max-w-7xl mx-auto px-4 mb-20">
        <div className="border-b border-slate-200 flex gap-6 text-sm font-semibold mb-8">
          <button 
            onClick={() => setActiveTab('desc')}
            className={`pb-3 border-b-2 transition-colors ${activeTab === 'desc' ? 'border-indigo-600 text-indigo-700 font-bold' : 'border-transparent text-slate-500 hover:text-slate-900'}`}
          >
            توضیحات و سرفصل‌ها
          </button>
          <button 
            onClick={() => setActiveTab('specs')}
            className={`pb-3 border-b-2 transition-colors ${activeTab === 'specs' ? 'border-indigo-600 text-indigo-700 font-bold' : 'border-transparent text-slate-500 hover:text-slate-900'}`}
          >
            مشخصات فنی و فیزیکی
          </button>
          <button 
            onClick={() => setActiveTab('reviews')}
            className={`pb-3 border-b-2 transition-colors ${activeTab === 'reviews' ? 'border-indigo-600 text-indigo-700 font-bold' : 'border-transparent text-slate-500 hover:text-slate-900'}`}
          >
            نظرات کاربران ({localReviews.length.toLocaleString('fa-IR')})
          </button>
        </div>

        {/* Tab contents */}
        <div className="bg-white border border-indigo-100 rounded-3xl p-6 md:p-8 shadow-xs">
          
          {/* TAB 1: Description */}
          {activeTab === 'desc' && (
            <div className="space-y-6">
              <div className="prose prose-slate max-w-none text-xs leading-relaxed text-slate-700 space-y-4">
                {product.description.split('\n\n').map((paragraph, index) => (
                  <p key={index} className="whitespace-pre-line leading-relaxed text-slate-700">
                    {paragraph}
                  </p>
                ))}
              </div>

              {product.tableOfContents && (
                <div className="space-y-3 pt-4 border-t border-slate-100">
                  <h4 className="text-xs font-extrabold text-slate-900 flex items-center gap-2">
                    <BookOpen size={14} className="text-indigo-600" />
                    <span>سرفصل‌های کتاب و آموزش</span>
                  </h4>
                  <ul className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs text-slate-600 pr-4 list-disc">
                    {product.tableOfContents.map((chapter, i) => (
                      <li key={i}>{chapter}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: Specs */}
          {activeTab === 'specs' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="flex justify-between p-3.5 bg-slate-50 rounded-xl border border-slate-100">
                <span className="text-slate-500">پدیدآورنده / گوینده:</span>
                <strong className="text-slate-900">{product.author}</strong>
              </div>
              <div className="flex justify-between p-3.5 bg-slate-50 rounded-xl border border-slate-100">
                <span className="text-slate-500">فرمت ارائه:</span>
                <strong className="text-slate-900">{product.format || 'دیجیتال دانلودی'}</strong>
              </div>
              {product.pages && (
                <div className="flex justify-between p-3.5 bg-slate-50 rounded-xl border border-slate-100">
                  <span className="text-slate-500">تعداد صفحات کتاب:</span>
                  <strong className="text-slate-900 font-mono">{product.pages.toLocaleString('fa-IR')} صفحه</strong>
                </div>
              )}
              {product.duration && (
                <div className="flex justify-between p-3.5 bg-slate-50 rounded-xl border border-slate-100">
                  <span className="text-slate-500">مدت زمان آموزش:</span>
                  <strong className="text-slate-900 font-mono">{product.duration}</strong>
                </div>
              )}
              <div className="flex justify-between p-3.5 bg-slate-50 rounded-xl border border-slate-100">
                <span className="text-slate-500">ناشر:</span>
                <strong className="text-slate-900">گروه آموزشی و پژوهشی چهل دروازه</strong>
              </div>
              <div className="flex justify-between p-3.5 bg-slate-50 rounded-xl border border-slate-100">
                <span className="text-slate-500">زبان اثر:</span>
                <strong className="text-slate-900">فارسی</strong>
              </div>
            </div>
          )}

          {/* TAB 3: Reviews */}
          {activeTab === 'reviews' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10">
              
              {/* Existing Reviews List (Span 7) */}
              <div className="lg:col-span-7 space-y-4 max-h-[500px] overflow-y-auto pr-2">
                {localReviews.length === 0 ? (
                  <p className="text-xs text-slate-500 text-center py-12">اولین کسی باشید که برای این محصول دیدگاه ثبت می‌کند.</p>
                ) : (
                  localReviews.map((rev) => (
                    <div key={rev.id} className="p-4 bg-slate-50 border border-slate-200/60 rounded-2xl space-y-2">
                      <div className="flex justify-between items-center text-xs">
                        <div className="flex items-center gap-2">
                          <strong className="text-slate-900">{rev.authorName}</strong>
                          {rev.verifiedPurchase && (
                            <span className="text-[9px] bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-0.5 rounded-full font-bold">خریدار تایید شده</span>
                          )}
                        </div>
                        <span className="text-[10px] text-slate-400 font-mono">{rev.date}</span>
                      </div>
                      
                      <div className="flex gap-1">
                        {[...Array(5)].map((_, i) => (
                          <Star key={i} size={11} className={i < rev.rating ? 'fill-amber-400 text-amber-400' : 'text-slate-300'} />
                        ))}
                      </div>

                      <p className="text-xs text-slate-600 leading-relaxed pt-1">{rev.comment}</p>
                    </div>
                  ))
                )}
              </div>

              {/* Leave a review form (Span 5) */}
              <div className="lg:col-span-5 p-5 bg-slate-50 border border-indigo-100 rounded-2xl h-fit space-y-4">
                <span className="block text-xs font-bold text-slate-900 flex items-center gap-2">
                  <MessageSquare size={14} className="text-indigo-600" />
                  <span>ثبت تجربه یا نظر در مورد این اثر</span>
                </span>
                
                <form onSubmit={handleReviewSubmit} className="space-y-4 text-xs">
                  <div className="space-y-1.5">
                    <label className="text-slate-600 block">نام نمایشی شما:</label>
                    <input 
                      id="review-name"
                      type="text" 
                      required
                      value={reviewName}
                      onChange={(e) => setReviewName(e.target.value)}
                      placeholder="مانند: نیما فرهمند"
                      className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-slate-900 focus:outline-none focus:border-indigo-500 shadow-xs"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-slate-600 block">امتیاز شما:</label>
                    <div className="flex gap-2">
                      {[1, 2, 3, 4, 5].map((star) => (
                        <button
                          key={star}
                          type="button"
                          onClick={() => setReviewRating(star)}
                          className="p-1"
                        >
                          <Star 
                            size={18} 
                            className={star <= reviewRating ? 'fill-amber-400 text-amber-400' : 'text-slate-300'} 
                          />
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-slate-600 block">دیدگاه یا سوال شما:</label>
                    <textarea 
                      id="review-comment"
                      required
                      rows={4}
                      value={reviewComment}
                      onChange={(e) => setReviewComment(e.target.value)}
                      placeholder="تجربه خود از تمارین این کتاب یا دوره را برای راهنمایی سایرین بنویسید..."
                      className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-slate-900 focus:outline-none focus:border-indigo-500 shadow-xs"
                    />
                  </div>

                  <button
                    id="submit-review-btn"
                    type="submit"
                    className="w-full geom-button-primary text-white font-bold text-xs py-3 rounded-xl transition-all shadow-sm"
                  >
                    ثبت دیدگاه نهایی
                  </button>
                </form>
              </div>

            </div>
          )}

        </div>
      </section>

      {/* Related Products list */}
      {relatedProducts.length > 0 && (
        <section className="max-w-7xl mx-auto px-4 py-12 border-t border-slate-200 space-y-8">
          <div className="space-y-1">
            <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
              <Sparkles size={16} className="text-indigo-600" />
              <span>محصولات مرتبط پیشنهادی</span>
            </h2>
            <p className="text-xs text-slate-500">سایر آثار آموزشی مکمل در این حوزه آگاهی</p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
            {relatedProducts.map((prod) => (
              <ProductCard key={prod.id} product={prod} />
            ))}
          </div>
        </section>
      )}

      {/* Zoom Image Overlay Modal */}
      <AnimatePresence>
        {isZoomOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsZoomOpen(false)}
              className="fixed inset-0 bg-slate-950/80 backdrop-blur-xs cursor-zoom-out"
            />
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="max-w-xl max-h-[90vh] rounded-3xl overflow-hidden border border-indigo-200 bg-white relative z-10 p-2 shadow-2xl"
            >
              <img 
                src={product.images[selectedImageIndex] || product.images[0]} 
                alt={product.title} 
                className="w-full h-full object-contain rounded-2xl"
                referrerPolicy="no-referrer"
              />
              <button 
                onClick={() => setIsZoomOpen(false)}
                className="absolute top-4 right-4 bg-slate-900/80 hover:bg-slate-900 text-white px-4 py-2 rounded-full border border-white/20 text-xs font-bold backdrop-blur-xs"
              >
                بستن ×
              </button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </>
  );
}
