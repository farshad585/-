/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import { Product } from '../types';
import { Heart, ShoppingCart, Star, Eye, Loader2 } from 'lucide-react';
import { motion } from 'motion/react';

interface ProductCardProps {
  key?: string | number;
  product: Product;
}

export default function ProductCard({ product }: ProductCardProps) {
  const { addToCart, wishlist, toggleWishlist, setSelectedProductId } = useApp();

  const isWishlisted = wishlist.includes(product.id);
  const isPreOrder = product.isPreOrder || product.id === '45363';
  const isOutOfStock = product.stock === 0 && !isPreOrder;
  const currentPrice = product.id === '45363' ? 3900000 : product.price;
  const currentSalePrice = product.salePrice && product.salePrice < currentPrice
    ? product.salePrice
    : (product.id === '45363' ? 3510000 : undefined);
  const discountPercent = (currentSalePrice && !isOutOfStock)
    ? Math.round(((currentPrice - currentSalePrice) / currentPrice) * 100) 
    : 0;

  const [isAdding, setIsAdding] = useState(false);

  const formatPrice = (price: number) => {
    if (isOutOfStock) return '۰ تومان';
    if (price === 0) return 'رایگان';
    return price.toLocaleString('fa-IR') + ' تومان';
  };

  const handleQuickAdd = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isAdding) return;
    setIsAdding(true);
    setTimeout(() => {
      const format = isPreOrder ? 'پیش‌فروش چاپ جدید (ارسال: فروردین ماه ۱۴۰۶)' : undefined;
      const targetProduct = product.id === '45363' 
        ? { ...product, price: currentPrice, salePrice: currentSalePrice, isPreOrder: true } 
        : product;
      addToCart(targetProduct, 1, format);
      setIsAdding(false);
    }, 850);
  };

  const handleWishlistClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    toggleWishlist(product.id);
  };

  const handleCardClick = () => {
    setSelectedProductId(product.id);
  };

  const getTypeLabel = (type: Product['type']) => {
    switch (type) {
      case 'printed': return 'کتاب چاپی';
      case 'pdf': return 'نسخه PDF';
      case 'audio': return 'کتاب صوتی';
      case 'course': return 'دوره آموزشی';
      default: return 'محصول';
    }
  };

  const getTypeColor = (type: Product['type']) => {
    switch (type) {
      case 'printed': return 'bg-amber-100 text-amber-900 border-amber-300';
      case 'pdf': return 'bg-blue-100 text-blue-900 border-blue-300';
      case 'audio': return 'bg-purple-100 text-purple-900 border-purple-300';
      case 'course': return 'bg-emerald-100 text-emerald-900 border-emerald-300';
      default: return 'bg-slate-100 text-slate-800';
    }
  };

  return (
    <div className="relative group h-full">
      <motion.div
        whileHover={{ y: -4 }}
        transition={{ duration: 0.2 }}
        onClick={handleCardClick}
        className="bg-white rounded-2xl overflow-hidden cursor-pointer border border-[#EEEAF9] hover:border-[#8175CC] transition-all flex flex-col h-full relative shadow-xs hover:shadow-md"
      >
        {/* Top Badges: Black Friday Discount & Stock/Pre-order */}
        <div className="absolute top-2.5 inset-x-2.5 z-10 flex flex-wrap items-start justify-between gap-1.5 pointer-events-none">
          {discountPercent > 0 ? (
            <span className="bg-slate-900 text-amber-300 border border-amber-400/50 font-extrabold text-[10px] px-2.5 py-0.5 rounded-full shadow-xs">
              {discountPercent.toLocaleString('fa-IR')}٪ تخفیف بلک‌فرایدی
            </span>
          ) : (
            <span />
          )}

          {/* Stock warning or Pre-order */}
          {isPreOrder ? (
            <span className="bg-amber-500 text-slate-950 font-black text-[9px] px-2.5 py-0.5 rounded-full shadow-xs">
              آغاز پیش‌فروش چاپ جدید
            </span>
          ) : product.stock > 0 && product.stock <= 5 ? (
            <span className="bg-amber-600 text-white text-[9px] px-2 py-0.5 rounded-full font-bold shadow-xs">
              فقط {product.stock.toLocaleString('fa-IR')} عدد باقی مانده!
            </span>
          ) : product.stock === 0 ? (
            <span className="bg-slate-600 text-slate-100 text-[9px] px-2 py-0.5 rounded-full font-medium">
              ناموجود
            </span>
          ) : null}
        </div>

        {/* Image Container with Hover zoom */}
        <div className="relative aspect-3/4 overflow-hidden bg-[#F7F5FC] border-b border-[#EEEAF9]">
          <img
            src={product.images[0]}
            alt={product.title}
            loading="lazy"
            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
            referrerPolicy="no-referrer"
          />
          {/* Hover action overlay */}
          <div className="absolute inset-0 bg-[#25243A]/40 opacity-0 group-hover:opacity-100 transition-opacity duration-300 flex items-center justify-center gap-3 backdrop-blur-xs">
            <button
              onClick={(e) => { e.stopPropagation(); handleCardClick(); }}
              className="p-2.5 bg-white hover:bg-[#6557B8] hover:text-white rounded-full text-[#25243A] transition-colors shadow-md"
              title="مشاهده جزئیات"
            >
              <Eye size={16} />
            </button>
            {(product.stock > 0 || isPreOrder) && (
              <button
                onClick={handleQuickAdd}
                className="p-2.5 bg-white hover:bg-[#6557B8] hover:text-white rounded-full text-[#25243A] transition-colors shadow-md"
                title={isPreOrder ? "پیش‌خرید چاپ جدید" : "افزودن سریع به سبد"}
              >
                <ShoppingCart size={16} />
              </button>
            )}
          </div>
        </div>

        {/* Card Content */}
        <div className="p-4 flex flex-col flex-grow justify-between gap-3">
          <div>
            {/* Tag / Category and Badge Type */}
            <div className="flex justify-between items-center mb-2.5">
              <span className={`text-[9px] px-2.5 py-0.5 rounded-full border ${getTypeColor(product.type)} font-bold`}>
                {getTypeLabel(product.type)}
              </span>
              <div className="flex items-center gap-1 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200">
                <span className="text-[10px] text-[#25243A] font-mono font-bold">{product.rating.toLocaleString('fa-IR')}</span>
                <Star size={10} className="fill-[#D49B27] text-[#D49B27]" />
              </div>
            </div>

            {/* Title */}
            <h3 className="text-xs font-bold text-[#25243A] leading-relaxed line-clamp-2 group-hover:text-[#6557B8] transition-colors mb-1">
              {product.title}
            </h3>

            {/* English Subtitle */}
            <p dir="ltr" className="text-[9px] font-mono text-[#6D6A7C] uppercase tracking-wider truncate mb-2 text-right">
              {product.englishTitle}
            </p>

            {/* Short description */}
            <p className="text-[10px] text-[#6D6A7C] line-clamp-2 leading-relaxed">
              {product.shortDescription}
            </p>
          </div>

          {/* Pricing & Cart Action Row */}
          <div className="border-t border-[#EEEAF9] pt-3 flex justify-between items-center mt-auto">
            {/* Prices */}
            <div className="flex flex-col">
              {isOutOfStock ? (
                <span className="text-xs font-bold text-[#6D6A7C] font-sans">
                  ۰ تومان
                </span>
              ) : currentSalePrice ? (
                <>
                  <span className="text-[10px] text-[#6D6A7C] line-through font-mono">
                    {formatPrice(currentPrice)}
                  </span>
                  <span className="text-xs font-bold text-[#6557B8] font-sans">
                    {formatPrice(currentSalePrice)}
                  </span>
                </>
              ) : (
                <span className="text-xs font-bold text-[#25243A] font-sans">
                  {formatPrice(currentPrice)}
                </span>
              )}
            </div>

            {/* Quick Add and Wishlist */}
            <div className="flex items-center gap-1.5">
              <button
                onClick={handleWishlistClick}
                className={`p-1.5 rounded-lg transition-colors border ${
                  isWishlisted 
                    ? 'bg-[#EEEAF9] text-[#6557B8] border-[#8175CC]' 
                    : 'bg-[#F7F5FC] text-[#6D6A7C] hover:text-[#6557B8] border-transparent'
                }`}
                title={isWishlisted ? "حذف از علاقه‌مندی‌ها" : "افزودن به علاقه‌مندی‌ها"}
              >
                <Heart size={13} className={isWishlisted ? 'fill-[#6557B8] text-[#6557B8]' : ''} />
              </button>
              
              {(product.stock > 0 || isPreOrder) && (
                <button
                  onClick={handleQuickAdd}
                  disabled={isAdding}
                  className="p-1.5 bg-[#EEEAF9] text-[#6557B8] border border-[#DCD5F3] hover:bg-[#6557B8] hover:text-white rounded-lg transition-all disabled:opacity-80 cursor-pointer"
                  title={isPreOrder ? "پیش‌خرید چاپ جدید" : "خرید"}
                >
                  {isAdding ? (
                    <Loader2 size={13} className="animate-spin text-[#6557B8]" />
                  ) : (
                    <ShoppingCart size={13} />
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      </motion.div>
    </div>
  );
}
