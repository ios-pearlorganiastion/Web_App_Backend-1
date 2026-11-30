import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ConflictException, NotFoundException, ValidationPipe } from '@nestjs/common';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { ProductsService } from './products.service';
import { PrismaService } from '../database/prisma.service';
import { UpdateProductDto } from './dto/update-product.dto';
import { PRODUCT_UPLOAD_DIR } from '../uploads/uploads.config';

jest.mock('node:fs', () => ({
  ...jest.requireActual('node:fs'),
  existsSync: jest.fn(),
  unlinkSync: jest.fn(),
}));

/**
 * A fake stand-in for PrismaService. Unit tests should not hit a real
 * database — that would make them slow and flaky. This mock lets us
 * control exactly what the "database" returns for each test.
 */
const mockPrismaService = {
  product: {
    create: jest.fn(),
    findMany: jest.fn(),
    findUnique: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    count: jest.fn(),
  },
  productVariant: {
    create: jest.fn(),
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
    delete: jest.fn(),
    count: jest.fn(),
  },
  inventory: {
    findMany: jest.fn(),
  },
  stockReservation: {
    groupBy: jest.fn(),
  },
  category: {
    findUnique: jest.fn(),
  },
  orderItem: {
    count: jest.fn(),
  },
  $transaction: jest.fn(),
};

describe('ProductsService', () => {
  let service: ProductsService;

  beforeEach(async () => {
    jest.clearAllMocks();
    (fs.existsSync as jest.Mock).mockReturnValue(true);
    // attachAvailability's two batch queries — most tests don't care about
    // stock, so default them to "nothing found" unless a test overrides.
    mockPrismaService.inventory.findMany.mockResolvedValue([]);
    mockPrismaService.stockReservation.groupBy.mockResolvedValue([]);

    const module: TestingModule = await Test.createTestingModule({
      providers: [ProductsService, { provide: PrismaService, useValue: mockPrismaService }],
    }).compile();

    service = module.get<ProductsService>(ProductsService);
  });

  describe('create', () => {
    const validDto = {
      name: 'Tata Sugar',
      categoryId: 'cat_1',
      variants: [{ sku: 'SUGAR-1KG', mrp: 55, sellingPrice: 52, unit: 'KG', weight: 1 }],
    };

    it('creates a product with its variants and auto-generates a slug when none is given', async () => {
      mockPrismaService.product.create.mockResolvedValue({ id: 'prod_1', ...validDto });

      const result = await service.create(validDto as any);

      expect(mockPrismaService.product.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            slug: 'tata-sugar',
            variants: { create: [expect.objectContaining({ sku: 'SUGAR-1KG' })] },
          }),
        }),
      );
      expect(result).toEqual({ id: 'prod_1', ...validDto });
    });

    it('rejects the whole product if any variant has sellingPrice greater than mrp', async () => {
      const invalidDto = {
        ...validDto,
        variants: [{ sku: 'SUGAR-1KG', mrp: 50, sellingPrice: 80, unit: 'KG', weight: 1 }],
      };

      await expect(service.create(invalidDto as any)).rejects.toThrow(BadRequestException);
      expect(mockPrismaService.product.create).not.toHaveBeenCalled();
    });

    it('rejects product creation when duplicate SKUs are passed in variants list', async () => {
      const dtoWithDuplicateSkus = {
        ...validDto,
        variants: [
          { sku: 'SUGAR-1KG', mrp: 50, sellingPrice: 40, unit: 'KG', weight: 1 },
          { sku: 'SUGAR-1KG', mrp: 100, sellingPrice: 80, unit: 'KG', weight: 2 },
        ],
      };

      await expect(service.create(dtoWithDuplicateSkus as any)).rejects.toThrow(BadRequestException);
      expect(mockPrismaService.product.create).not.toHaveBeenCalled();
    });

    it('rejects product creation when SKU already exists in database with ConflictException', async () => {
      mockPrismaService.productVariant.findFirst.mockResolvedValueOnce({
        id: 'var_existing',
        sku: 'SUGAR-1KG',
      });

      await expect(service.create(validDto as any)).rejects.toThrow(ConflictException);
      expect(mockPrismaService.product.create).not.toHaveBeenCalled();
    });

    it('handles uploaded files and formats imageUrl and images with BASE_URL', async () => {
      const dto = {
        name: 'Tata Salt',
        categoryId: 'cat_1',
        variants: [{ sku: 'SALT-1KG', mrp: 28, sellingPrice: 25, unit: 'KG', weight: 1 }],
      };
      const files = [
        { fieldname: 'images', filename: 'photo1.jpg' },
        { fieldname: 'images', filename: 'photo2.jpg' },
      ] as any;

      mockPrismaService.product.create.mockImplementation(({ data }) =>
        Promise.resolve({
          id: 'prod_1',
          ...data,
          variants: [{ id: 'var_1', sku: 'SALT-1KG', mrp: 28, sellingPrice: 25, unit: 'KG', weight: 1 }],
        }),
      );

      const result = await service.create(dto as any, files);

      expect(mockPrismaService.product.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            imageUrl: expect.stringContaining('/uploads/products/photo1.jpg'),
            images: [
              expect.stringContaining('/uploads/products/photo1.jpg'),
              expect.stringContaining('/uploads/products/photo2.jpg'),
            ],
          }),
        }),
      );
      expect(result.imageUrl).toContain('/uploads/products/photo1.jpg');
    });
  });

  describe('findOne', () => {
    it('returns the product when found', async () => {
      const product = { id: 'prod_1', name: 'Tata Sugar', variants: [] };
      mockPrismaService.product.findUnique.mockResolvedValue(product);

      const result = await service.findOne('prod_1');

      expect(result).toEqual(product);
    });

    it('throws NotFoundException when the product does not exist', async () => {
      mockPrismaService.product.findUnique.mockResolvedValue(null);

      await expect(service.findOne('missing')).rejects.toThrow(NotFoundException);
    });

    it('marks a variant available when in stock and sellable', async () => {
      mockPrismaService.product.findUnique.mockResolvedValue({
        id: 'prod_1',
        variants: [{ id: 'var_1' }],
      });
      mockPrismaService.inventory.findMany.mockResolvedValue([
        { variantId: 'var_1', quantityOnHand: 10, isSellable: true, lowStockThreshold: null },
      ]);
      mockPrismaService.stockReservation.groupBy.mockResolvedValue([]);

      const result = await service.findOne('prod_1');

      expect(result.variants[0]).toEqual(
        expect.objectContaining({ isAvailable: true, isLowStock: false }),
      );
    });

    it('marks a variant unavailable when marked not sellable, even with stock on hand', async () => {
      mockPrismaService.product.findUnique.mockResolvedValue({
        id: 'prod_1',
        variants: [{ id: 'var_1' }],
      });
      mockPrismaService.inventory.findMany.mockResolvedValue([
        { variantId: 'var_1', quantityOnHand: 10, isSellable: false, lowStockThreshold: null },
      ]);
      mockPrismaService.stockReservation.groupBy.mockResolvedValue([]);

      const result = await service.findOne('prod_1');

      expect(result.variants[0].isAvailable).toBe(false);
    });

    it('marks a variant unavailable once active reservations consume all remaining stock', async () => {
      mockPrismaService.product.findUnique.mockResolvedValue({
        id: 'prod_1',
        variants: [{ id: 'var_1' }],
      });
      mockPrismaService.inventory.findMany.mockResolvedValue([
        { variantId: 'var_1', quantityOnHand: 5, isSellable: true, lowStockThreshold: null },
      ]);
      mockPrismaService.stockReservation.groupBy.mockResolvedValue([
        { variantId: 'var_1', _sum: { quantity: 5 } },
      ]);

      const result = await service.findOne('prod_1');

      expect(result.variants[0].isAvailable).toBe(false);
    });

    it('flags low stock using the product-specific threshold when set', async () => {
      mockPrismaService.product.findUnique.mockResolvedValue({
        id: 'prod_1',
        variants: [{ id: 'var_1' }],
      });
      mockPrismaService.inventory.findMany.mockResolvedValue([
        { variantId: 'var_1', quantityOnHand: 3, isSellable: true, lowStockThreshold: 10 },
      ]);
      mockPrismaService.stockReservation.groupBy.mockResolvedValue([]);

      const result = await service.findOne('prod_1');

      expect(result.variants[0]).toEqual(
        expect.objectContaining({ isAvailable: true, isLowStock: true }),
      );
    });
  });

  describe('findBySku', () => {
    it('returns the variant (with its parent product) when the SKU exists', async () => {
      const variant = { id: 'var_1', sku: 'SUGAR-1KG', product: { name: 'Tata Sugar' } };
      mockPrismaService.productVariant.findUnique.mockResolvedValue(variant);

      const result = await service.findBySku('SUGAR-1KG');

      expect(result).toEqual({ ...variant, isAvailable: false, isLowStock: false });
    });

    it('throws NotFoundException when no variant has that SKU', async () => {
      mockPrismaService.productVariant.findUnique.mockResolvedValue(null);

      await expect(service.findBySku('UNKNOWN')).rejects.toThrow(NotFoundException);
    });
  });

  describe('findByCategory', () => {
    it('returns products for the category when the category exists', async () => {
      mockPrismaService.category.findUnique.mockResolvedValue({ id: 'cat_1', name: 'Groceries' });
      const items = [{ id: 'prod_1', categoryId: 'cat_1', variants: [] }];
      mockPrismaService.$transaction.mockResolvedValue([items, 1]);

      const result = await service.findByCategory('cat_1', { page: 1, limit: 10 } as any);

      expect(mockPrismaService.category.findUnique).toHaveBeenCalledWith({ where: { id: 'cat_1' } });
      expect(result.items).toEqual(items);
      expect(result.meta).toEqual({ total: 1, page: 1, limit: 10, totalPages: 1 });
    });

    it('throws NotFoundException when the category does not exist', async () => {
      mockPrismaService.category.findUnique.mockResolvedValue(null);

      await expect(service.findByCategory('missing_cat')).rejects.toThrow(NotFoundException);
      expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('findAll', () => {
    it('paginates results and returns pagination metadata', async () => {
      const items = [
        { id: 'prod_1', variants: [] },
        { id: 'prod_2', variants: [] },
      ];
      mockPrismaService.$transaction.mockResolvedValue([items, 42]);

      const result = await service.findAll({ page: 2, limit: 2 } as any);

      expect(result.items).toEqual(items);
      expect(result.meta).toEqual({ total: 42, page: 2, limit: 2, totalPages: 21 });
    });
  });

  describe('uploadImages', () => {
    it('uploads multiple images, formats full URLs using BASE_URL and updates product', async () => {
      const existingProduct = {
        id: 'prod_1',
        imageUrl: null,
        images: [],
        variants: [],
      };
      mockPrismaService.product.findUnique.mockResolvedValue(existingProduct);
      mockPrismaService.product.update.mockImplementation(({ data }) =>
        Promise.resolve({ id: 'prod_1', ...data, variants: [] }),
      );

      const files = [
        { filename: 'img1.jpg' },
        { filename: 'img2.jpg' },
      ] as any;

      const result = await service.uploadImages('prod_1', files);

      expect(mockPrismaService.product.findUnique).toHaveBeenCalledWith({ where: { id: 'prod_1' } });
      expect(mockPrismaService.product.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'prod_1' },
          data: expect.objectContaining({
            imageUrl: expect.stringContaining('/uploads/products/img1.jpg'),
            images: [
              expect.stringContaining('/uploads/products/img1.jpg'),
              expect.stringContaining('/uploads/products/img2.jpg'),
            ],
          }),
        }),
      );
      expect(result.urls.length).toBe(2);
      expect(result.product.images.length).toBe(2);
    });

    it('throws BadRequestException when no files are uploaded', async () => {
      await expect(service.uploadImages('prod_1', [])).rejects.toThrow(BadRequestException);
    });

    it('throws NotFoundException when product does not exist', async () => {
      mockPrismaService.product.findUnique.mockResolvedValue(null);

      await expect(
        service.uploadImages('missing_prod', [{ filename: 'test.jpg' }] as any),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('remove', () => {
    it('permanently deletes the product and all its variants from the database', async () => {
      mockPrismaService.product.findUnique.mockResolvedValue({ id: 'prod_1', variants: [{ id: 'var_1' }] });
      mockPrismaService.orderItem.count.mockResolvedValue(0);
      mockPrismaService.$transaction.mockImplementation(async (cb) => {
        if (typeof cb === 'function') {
          return cb({
            cartItem: { deleteMany: jest.fn().mockResolvedValue({}) },
            inventoryTransaction: { deleteMany: jest.fn().mockResolvedValue({}) },
            stockReservation: { deleteMany: jest.fn().mockResolvedValue({}) },
            inventory: { deleteMany: jest.fn().mockResolvedValue({}) },
            productVariant: { deleteMany: jest.fn().mockResolvedValue({}) },
            product: { delete: jest.fn().mockResolvedValue({}) },
          });
        }
        return cb;
      });

      const result = await service.remove('prod_1');
      expect(result).toEqual({ message: 'Product deleted successfully', id: 'prod_1' });
    });

    it('throws NotFoundException when the product does not exist', async () => {
      mockPrismaService.product.findUnique.mockResolvedValue(null);

      await expect(service.remove('missing')).rejects.toThrow(NotFoundException);
    });
  });

  describe('addVariant', () => {
    it('adds a new pack size to an existing product', async () => {
      mockPrismaService.product.findUnique.mockResolvedValue({ id: 'prod_1', variants: [] });
      const dto = { sku: 'SUGAR-5KG', mrp: 260, sellingPrice: 250, unit: 'KG', weight: 5 };
      mockPrismaService.productVariant.create.mockResolvedValue({ id: 'var_2', ...dto });

      const result = await service.addVariant('prod_1', dto as any);

      expect(result).toEqual({ id: 'var_2', ...dto });
    });

    it('rejects a new variant with sellingPrice greater than mrp', async () => {
      mockPrismaService.product.findUnique.mockResolvedValue({ id: 'prod_1', variants: [] });
      const dto = { sku: 'BAD', mrp: 50, sellingPrice: 60, unit: 'KG', weight: 1 };

      await expect(service.addVariant('prod_1', dto as any)).rejects.toThrow(BadRequestException);
      expect(mockPrismaService.productVariant.create).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    const baseUrl = 'https://api.cdshoppinghub.com';
    const existingProduct = {
      id: 'prod_1',
      name: 'Tata Sugar',
      imageUrl: `${baseUrl}/uploads/products/img0.jpg`,
      images: [
        `${baseUrl}/uploads/products/img0.jpg`,
        `${baseUrl}/uploads/products/img1.jpg`,
        `${baseUrl}/uploads/products/img2.jpg`,
      ],
      variants: [],
    };

    it('updates only the targeted image by fieldname index and leaves other images unchanged', async () => {
      mockPrismaService.product.findUnique.mockResolvedValue(existingProduct);
      mockPrismaService.product.update.mockImplementation(({ data }) =>
        Promise.resolve({ ...existingProduct, ...data, variants: [] }),
      );

      const files = [{ fieldname: 'images[1]', filename: 'new-img1.jpg', path: '/tmp/new-img1.jpg' }] as any;
      const result = await service.update('prod_1', {} as UpdateProductDto, files);

      expect(mockPrismaService.product.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            imageUrl: expect.stringContaining('/uploads/products/img0.jpg'),
            images: [
              expect.stringContaining('/uploads/products/img0.jpg'),
              expect.stringContaining('/uploads/products/new-img1.jpg'),
              expect.stringContaining('/uploads/products/img2.jpg'),
            ],
          }),
        }),
      );
      expect(result.images).toHaveLength(3);
      expect(fs.unlinkSync).toHaveBeenCalledTimes(1);
      expect(fs.unlinkSync).toHaveBeenCalledWith(join(PRODUCT_UPLOAD_DIR, 'img1.jpg'));
    });

    it('updates only the targeted image by replaceImageIndexes and syncs imageUrl when index 0 is replaced', async () => {
      mockPrismaService.product.findUnique.mockResolvedValue(existingProduct);
      mockPrismaService.product.update.mockImplementation(({ data }) =>
        Promise.resolve({ ...existingProduct, ...data, variants: [] }),
      );

      const files = [{ fieldname: 'images', filename: 'new-img0.jpg', path: '/tmp/new-img0.jpg' }] as any;
      await service.update('prod_1', { replaceImageIndexes: [0] } as UpdateProductDto, files);

      expect(mockPrismaService.product.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            imageUrl: expect.stringContaining('/uploads/products/new-img0.jpg'),
            images: [
              expect.stringContaining('/uploads/products/new-img0.jpg'),
              expect.stringContaining('/uploads/products/img1.jpg'),
              expect.stringContaining('/uploads/products/img2.jpg'),
            ],
          }),
        }),
      );
      expect(fs.unlinkSync).toHaveBeenCalledTimes(1);
      expect(fs.unlinkSync).toHaveBeenCalledWith(join(PRODUCT_UPLOAD_DIR, 'img0.jpg'));
    });

    it('updates only the targeted image by replaceImageUrls regardless of host difference', async () => {
      mockPrismaService.product.findUnique.mockResolvedValue(existingProduct);
      mockPrismaService.product.update.mockImplementation(({ data }) =>
        Promise.resolve({ ...existingProduct, ...data, variants: [] }),
      );

      const files = [{ fieldname: 'file', filename: 'new-img2.jpg', path: '/tmp/new-img2.jpg' }] as any;
      await service.update(
        'prod_1',
        { replaceImageUrls: ['http://localhost:3001/uploads/products/img2.jpg'] } as UpdateProductDto,
        files,
      );

      expect(mockPrismaService.product.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            imageUrl: expect.stringContaining('/uploads/products/img0.jpg'),
            images: [
              expect.stringContaining('/uploads/products/img0.jpg'),
              expect.stringContaining('/uploads/products/img1.jpg'),
              expect.stringContaining('/uploads/products/new-img2.jpg'),
            ],
          }),
        }),
      );
      expect(fs.unlinkSync).toHaveBeenCalledTimes(1);
      expect(fs.unlinkSync).toHaveBeenCalledWith(join(PRODUCT_UPLOAD_DIR, 'img2.jpg'));
    });

    it('appends newly uploaded images when no target index, url, or replace flag is given', async () => {
      mockPrismaService.product.findUnique.mockResolvedValue(existingProduct);
      mockPrismaService.product.update.mockImplementation(({ data }) =>
        Promise.resolve({ ...existingProduct, ...data, variants: [] }),
      );

      const files = [{ fieldname: 'images', filename: 'img3.jpg', path: '/tmp/img3.jpg' }] as any;
      await service.update('prod_1', {} as UpdateProductDto, files);

      expect(mockPrismaService.product.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            imageUrl: expect.stringContaining('/uploads/products/img0.jpg'),
            images: [
              expect.stringContaining('/uploads/products/img0.jpg'),
              expect.stringContaining('/uploads/products/img1.jpg'),
              expect.stringContaining('/uploads/products/img2.jpg'),
              expect.stringContaining('/uploads/products/img3.jpg'),
            ],
          }),
        }),
      );
      expect(fs.unlinkSync).not.toHaveBeenCalled();
    });

    it('replaces all images when imageUpdateMode is replace (or replaceAllImages is true)', async () => {
      mockPrismaService.product.findUnique.mockResolvedValue(existingProduct);
      mockPrismaService.product.update.mockImplementation(({ data }) =>
        Promise.resolve({ ...existingProduct, ...data, variants: [] }),
      );

      const files = [
        { fieldname: 'images', filename: 'fresh0.jpg', path: '/tmp/fresh0.jpg' },
        { fieldname: 'images', filename: 'fresh1.jpg', path: '/tmp/fresh1.jpg' },
      ] as any;
      await service.update('prod_1', { imageUpdateMode: 'replace' } as UpdateProductDto, files);

      expect(mockPrismaService.product.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            imageUrl: expect.stringContaining('/uploads/products/fresh0.jpg'),
            images: [
              expect.stringContaining('/uploads/products/fresh0.jpg'),
              expect.stringContaining('/uploads/products/fresh1.jpg'),
            ],
          }),
        }),
      );
      expect(fs.unlinkSync).toHaveBeenCalledTimes(3);
      expect(fs.unlinkSync).toHaveBeenCalledWith(join(PRODUCT_UPLOAD_DIR, 'img0.jpg'));
      expect(fs.unlinkSync).toHaveBeenCalledWith(join(PRODUCT_UPLOAD_DIR, 'img1.jpg'));
      expect(fs.unlinkSync).toHaveBeenCalledWith(join(PRODUCT_UPLOAD_DIR, 'img2.jpg'));
    });

    it('removes specific images via removeImages and falls back imageUrl if primary was removed', async () => {
      mockPrismaService.product.findUnique.mockResolvedValue(existingProduct);
      mockPrismaService.product.update.mockImplementation(({ data }) =>
        Promise.resolve({ ...existingProduct, ...data, variants: [] }),
      );

      await service.update('prod_1', {
        removeImages: ['/uploads/products/img0.jpg'],
      } as UpdateProductDto);

      expect(mockPrismaService.product.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            imageUrl: expect.stringContaining('/uploads/products/img1.jpg'),
            images: [
              expect.stringContaining('/uploads/products/img1.jpg'),
              expect.stringContaining('/uploads/products/img2.jpg'),
            ],
          }),
        }),
      );
      expect(fs.unlinkSync).toHaveBeenCalledTimes(1);
      expect(fs.unlinkSync).toHaveBeenCalledWith(join(PRODUCT_UPLOAD_DIR, 'img0.jpg'));
    });

    it('preserves gallery images when only dto.imageUrl is updated to an existing gallery image', async () => {
      mockPrismaService.product.findUnique.mockResolvedValue(existingProduct);
      mockPrismaService.product.update.mockImplementation(({ data }) =>
        Promise.resolve({ ...existingProduct, ...data, variants: [] }),
      );

      await service.update('prod_1', {
        imageUrl: `${baseUrl}/uploads/products/img2.jpg`,
      } as UpdateProductDto);

      expect(mockPrismaService.product.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            imageUrl: `${baseUrl}/uploads/products/img2.jpg`,
            images: [
              expect.stringContaining('/uploads/products/img0.jpg'),
              expect.stringContaining('/uploads/products/img1.jpg'),
              expect.stringContaining('/uploads/products/img2.jpg'),
            ],
          }),
        }),
      );
      expect(fs.unlinkSync).not.toHaveBeenCalled();
    });

    it('ignores blank imageUrl form fields and cleans up superseded files on duplicate slot uploads', async () => {
      mockPrismaService.product.findUnique.mockResolvedValue(existingProduct);
      mockPrismaService.product.update.mockImplementation(({ data }) =>
        Promise.resolve({ ...existingProduct, ...data, variants: [] }),
      );

      const files = [
        { fieldname: 'images[1]', filename: 'temp-img1.jpg', path: '/tmp/temp-img1.jpg' },
        { fieldname: 'images[1]', filename: 'final-img1.jpg', path: '/tmp/final-img1.jpg' },
      ] as any;
      await service.update('prod_1', { imageUrl: '' } as UpdateProductDto, files);

      expect(mockPrismaService.product.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            imageUrl: expect.stringContaining('/uploads/products/img0.jpg'),
            images: [
              expect.stringContaining('/uploads/products/img0.jpg'),
              expect.stringContaining('/uploads/products/final-img1.jpg'),
              expect.stringContaining('/uploads/products/img2.jpg'),
            ],
          }),
        }),
      );
      expect(fs.unlinkSync).toHaveBeenCalledTimes(2);
      expect(fs.unlinkSync).toHaveBeenCalledWith(join(PRODUCT_UPLOAD_DIR, 'img1.jpg'));
      expect(fs.unlinkSync).toHaveBeenCalledWith(join(PRODUCT_UPLOAD_DIR, 'temp-img1.jpg'));
    });

    it('cleans up newly uploaded files and does not delete existing files when target URL is missing', async () => {
      mockPrismaService.product.findUnique.mockResolvedValue(existingProduct);
      const files = [{ fieldname: 'images', filename: 'new.jpg', path: '/tmp/new.jpg' }] as any;

      await expect(
        service.update(
          'prod_1',
          { replaceImageUrls: ['https://example.com/non-existent.jpg'] } as UpdateProductDto,
          files,
        ),
      ).rejects.toThrow(BadRequestException);

      expect(mockPrismaService.product.update).not.toHaveBeenCalled();
      expect(fs.unlinkSync).toHaveBeenCalledTimes(1);
      expect(fs.unlinkSync).toHaveBeenCalledWith('/tmp/new.jpg');
    });

    it('validates multipart image-update fields through Nest ValidationPipe without stripping them', async () => {
      const pipe = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      });

      const transformed = await pipe.transform(
        {
          replaceImageIndexes: '[1]',
          removeImages: '["/uploads/products/img2.jpg"]',
          replaceAllImages: 'false',
          imageUpdateMode: 'patch',
          images: '',
        },
        { type: 'body', metatype: UpdateProductDto },
      );

      expect(transformed).toMatchObject({
        replaceImageIndexes: [1],
        removeImages: ['/uploads/products/img2.jpg'],
        replaceAllImages: false,
        imageUpdateMode: 'patch',
        images: undefined,
      });
    });
  });

  describe('updateVariant', () => {
    it('rejects an update that would push sellingPrice above the existing mrp', async () => {
      mockPrismaService.productVariant.findFirst.mockResolvedValue({
        id: 'var_1',
        productId: 'prod_1',
        mrp: 55,
        sellingPrice: 52,
      });

      await expect(
        service.updateVariant('prod_1', 'var_1', { sellingPrice: 999 } as any),
      ).rejects.toThrow(BadRequestException);
      expect(mockPrismaService.productVariant.update).not.toHaveBeenCalled();
    });

    it('updates only the targeted variant image slot and preserves remaining images', async () => {
      mockPrismaService.productVariant.findFirst.mockResolvedValue({
        id: 'var_1',
        productId: 'prod_1',
        mrp: 55,
        sellingPrice: 52,
        imageUrl: 'https://api.cdshoppinghub.com/uploads/products/v0.jpg',
        images: [
          'https://api.cdshoppinghub.com/uploads/products/v0.jpg',
          'https://api.cdshoppinghub.com/uploads/products/v1.jpg',
        ],
      });
      mockPrismaService.productVariant.update.mockImplementation(({ data }) =>
        Promise.resolve({ id: 'var_1', productId: 'prod_1', ...data }),
      );

      const files = [{ fieldname: 'images[1]', filename: 'v1-new.jpg', path: '/tmp/v1-new.jpg' }] as any;
      await service.updateVariant('prod_1', 'var_1', {} as any, files);

      expect(mockPrismaService.productVariant.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            imageUrl: 'https://api.cdshoppinghub.com/uploads/products/v0.jpg',
            images: [
              'https://api.cdshoppinghub.com/uploads/products/v0.jpg',
              expect.stringContaining('/uploads/products/v1-new.jpg'),
            ],
          }),
        }),
      );
      expect(fs.unlinkSync).toHaveBeenCalledTimes(1);
      expect(fs.unlinkSync).toHaveBeenCalledWith(join(PRODUCT_UPLOAD_DIR, 'v1.jpg'));
    });
  });

  describe('removeVariant', () => {
    it('refuses to deactivate the only remaining active pack size on a product', async () => {
      mockPrismaService.productVariant.findFirst.mockResolvedValue({
        id: 'var_1',
        productId: 'prod_1',
        isActive: true,
      });
      mockPrismaService.productVariant.count.mockResolvedValue(0);

      await expect(service.removeVariant('prod_1', 'var_1')).rejects.toThrow(BadRequestException);
      expect(mockPrismaService.productVariant.update).not.toHaveBeenCalled();
      expect(mockPrismaService.productVariant.delete).not.toHaveBeenCalled();
    });

    it('deactivates a pack size (does not erase it) when other active sizes still exist', async () => {
      mockPrismaService.productVariant.findFirst.mockResolvedValue({
        id: 'var_1',
        productId: 'prod_1',
        isActive: true,
      });
      mockPrismaService.productVariant.count.mockResolvedValue(1);

      await service.removeVariant('prod_1', 'var_1');

      expect(mockPrismaService.productVariant.update).toHaveBeenCalledWith({
        where: { id: 'var_1' },
        data: { isActive: false },
      });
      expect(mockPrismaService.productVariant.delete).not.toHaveBeenCalled();
    });

    it('is a harmless no-op when the variant is already inactive, even if it is the only one', async () => {
      mockPrismaService.productVariant.findFirst.mockResolvedValue({
        id: 'var_1',
        productId: 'prod_1',
        isActive: false,
      });

      await service.removeVariant('prod_1', 'var_1');

      expect(mockPrismaService.productVariant.count).not.toHaveBeenCalled();
      expect(mockPrismaService.productVariant.update).toHaveBeenCalledWith({
        where: { id: 'var_1' },
        data: { isActive: false },
      });
    });

    it('throws NotFoundException when the variant does not belong to the product', async () => {
      mockPrismaService.productVariant.findFirst.mockResolvedValue(null);

      await expect(service.removeVariant('prod_1', 'missing')).rejects.toThrow(NotFoundException);
    });
  });
});
