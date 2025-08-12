use anchor_lang::prelude::*;
use anchor_spl::token::{self, Token, TokenAccount, Transfer, Mint, CloseAccount};
use anchor_spl::associated_token::AssociatedToken;

declare_id!("6Ev9xMEALPAAmhYgonzNBmkPwrYTGryBebQvtgPVgznQ");

#[program]
pub mod memeotc_platform {
    use super::*;

    // Platform fee wallet - replace with your actual wallet
    pub const PLATFORM_WALLET_STR: &str = "AFENnEJjveLVhLTNABbzWToTbLKUDF54CkDGGzyBhJuM";
    
    // Fees
    const LISTING_FEE: u64 = 20_000_000; // 0.02 SOL in lamports
    const PLATFORM_FEE_BPS: u64 = 50; // 0.5% in basis points

    pub fn create_listing(
        ctx: Context<CreateListing>,
        token_amount: u64,
        total_price: u64, // CHANGED: Direct total price instead of price per token
        duration_hours: u64,
        listing_nonce: u64,
    ) -> Result<()> {
        // Validate inputs
        require!(token_amount > 0, ErrorCode::InvalidAmount);
        require!(total_price > 0, ErrorCode::InvalidAmount);
        require!(duration_hours >= 1 && duration_hours <= 720, ErrorCode::InvalidDuration);
        
        let listing = &mut ctx.accounts.listing;
        let clock = Clock::get()?;
        
        // Set listing data
        listing.seller = ctx.accounts.seller.key();
        listing.token_mint = ctx.accounts.token_mint.key();
        listing.token_amount = token_amount;
        listing.total_price = total_price; // Direct assignment, no calculation needed
        listing.created_at = clock.unix_timestamp;
        listing.expires_at = clock.unix_timestamp
            .checked_add(duration_hours as i64 * 3600)
            .ok_or(ErrorCode::MathOverflow)?;
        listing.is_active = true;
        listing.listing_nonce = listing_nonce;
        listing.bump = ctx.bumps.listing;
        listing.escrow_bump = ctx.bumps.escrow_token_account;

        // Transfer tokens from seller to escrow FIRST (fail fast)
        let transfer_ctx = CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.seller_token_account.to_account_info(),
                to: ctx.accounts.escrow_token_account.to_account_info(),
                authority: ctx.accounts.seller.to_account_info(),
            },
        );
        token::transfer(transfer_ctx, token_amount)?;

        // Collect listing fee
        let listing_fee_transfer = anchor_lang::system_program::Transfer {
            from: ctx.accounts.seller.to_account_info(),
            to: ctx.accounts.platform_wallet.to_account_info(),
        };
        
        let listing_fee_ctx = CpiContext::new(
            ctx.accounts.system_program.to_account_info(),
            listing_fee_transfer,
        );
        
        anchor_lang::system_program::transfer(listing_fee_ctx, LISTING_FEE)?;

        emit!(ListingCreated {
            listing_id: listing.key(),
            seller: listing.seller,
            token_mint: listing.token_mint,
            token_amount: listing.token_amount,
            total_price: listing.total_price,
            expires_at: listing.expires_at,
        });

        Ok(())
    }

    pub fn buy_listing(ctx: Context<BuyListing>) -> Result<()> {
        let listing = &mut ctx.accounts.listing;
        let clock = Clock::get()?;

        // Check if listing is active and not expired
        require!(listing.is_active, ErrorCode::ListingNotActive);
        require!(clock.unix_timestamp <= listing.expires_at, ErrorCode::ListingExpired);

        // Calculate platform fee with overflow protection
        let platform_fee = listing.total_price
            .checked_mul(PLATFORM_FEE_BPS)
            .ok_or(ErrorCode::MathOverflow)?
            .checked_div(10000)
            .ok_or(ErrorCode::MathOverflow)?;
        
        let seller_amount = listing.total_price
            .checked_sub(platform_fee)
            .ok_or(ErrorCode::MathOverflow)?;

        // SECURE TRANSFER ORDER: Tokens first, then SOL
        // Transfer tokens from escrow to buyer FIRST
        let seeds = &[
            b"listing",
            listing.seller.as_ref(),
            listing.token_mint.as_ref(),
            &listing.listing_nonce.to_le_bytes(),
            &[listing.bump],
        ];
        let signer = &[&seeds[..]];

        let token_transfer_ctx = CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.escrow_token_account.to_account_info(),
                to: ctx.accounts.buyer_token_account.to_account_info(),
                authority: listing.to_account_info(),
            },
            signer,
        );
        
        token::transfer(token_transfer_ctx, listing.token_amount)?;

        // Close escrow account and send rent to seller
        let close_escrow_ctx = CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            CloseAccount {
                account: ctx.accounts.escrow_token_account.to_account_info(),
                destination: ctx.accounts.seller.to_account_info(),
                authority: listing.to_account_info(),
            },
            signer,
        );
        token::close_account(close_escrow_ctx)?;

        // NOW transfer SOL from buyer to seller (minus platform fee)
        let sol_to_seller = anchor_lang::system_program::Transfer {
            from: ctx.accounts.buyer.to_account_info(),
            to: ctx.accounts.seller.to_account_info(),
        };
        
        let sol_ctx = CpiContext::new(
            ctx.accounts.system_program.to_account_info(),
            sol_to_seller,
        );
        
        anchor_lang::system_program::transfer(sol_ctx, seller_amount)?;

        // Transfer platform fee to platform wallet
        let platform_fee_transfer = anchor_lang::system_program::Transfer {
            from: ctx.accounts.buyer.to_account_info(),
            to: ctx.accounts.platform_wallet.to_account_info(),
        };
        
        let platform_fee_ctx = CpiContext::new(
            ctx.accounts.system_program.to_account_info(),
            platform_fee_transfer,
        );
        
        anchor_lang::system_program::transfer(platform_fee_ctx, platform_fee)?;

        // Mark listing as inactive
        listing.is_active = false;

        emit!(ListingPurchased {
            listing_id: listing.key(),
            buyer: ctx.accounts.buyer.key(),
            seller: listing.seller,
            token_amount: listing.token_amount,
            total_price: listing.total_price,
            platform_fee,
        });

        Ok(())
    }

    pub fn cancel_listing(ctx: Context<CancelListing>) -> Result<()> {
        let listing = &mut ctx.accounts.listing;
        
        // Only seller can cancel
        require!(listing.seller == ctx.accounts.seller.key(), ErrorCode::Unauthorized);
        require!(listing.is_active, ErrorCode::ListingNotActive);

        // Return tokens to seller
        let seeds = &[
            b"listing",
            listing.seller.as_ref(),
            listing.token_mint.as_ref(),
            &listing.listing_nonce.to_le_bytes(),
            &[listing.bump],
        ];
        let signer = &[&seeds[..]];

        let token_transfer_ctx = CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.escrow_token_account.to_account_info(),
                to: ctx.accounts.seller_token_account.to_account_info(),
                authority: listing.to_account_info(),
            },
            signer,
        );
        
        token::transfer(token_transfer_ctx, listing.token_amount)?;

        // Close escrow account and send rent to seller
        let close_escrow_ctx = CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            CloseAccount {
                account: ctx.accounts.escrow_token_account.to_account_info(),
                destination: ctx.accounts.seller.to_account_info(),
                authority: listing.to_account_info(),
            },
            signer,
        );
        token::close_account(close_escrow_ctx)?;

        // Mark listing as inactive (no refund of listing fee)
        listing.is_active = false;

        emit!(ListingCancelled {
            listing_id: listing.key(),
            seller: listing.seller,
        });

        Ok(())
    }
}

// Account structures
#[derive(Accounts)]
#[instruction(token_amount: u64, total_price: u64, duration_hours: u64, listing_nonce: u64)]
pub struct CreateListing<'info> {
    #[account(
        init,
        payer = seller,
        space = 8 + Listing::LEN,
        seeds = [
            b"listing",
            seller.key().as_ref(),
            token_mint.key().as_ref(),
            &listing_nonce.to_le_bytes(),
        ],
        bump
    )]
    pub listing: Account<'info, Listing>,
    
    #[account(mut)]
    pub seller: Signer<'info>,
    
    pub token_mint: Account<'info, Mint>,
    
    #[account(
        mut,
        constraint = seller_token_account.owner == seller.key() @ ErrorCode::InvalidTokenAccount,
        constraint = seller_token_account.mint == token_mint.key() @ ErrorCode::InvalidTokenAccount,
        constraint = seller_token_account.amount >= token_amount @ ErrorCode::InsufficientTokens,
    )]
    pub seller_token_account: Account<'info, TokenAccount>,
    
    #[account(
        init,
        payer = seller,
        token::mint = token_mint,
        token::authority = listing,
        seeds = [b"escrow", listing.key().as_ref()],
        bump
    )]
    pub escrow_token_account: Account<'info, TokenAccount>,
    
    /// CHECK: Platform wallet for collecting fees
    #[account(mut, constraint = platform_wallet.key().to_string() == memeotc_platform::PLATFORM_WALLET_STR @ ErrorCode::InvalidPlatformWallet)]
    pub platform_wallet: AccountInfo<'info>,
    
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
pub struct BuyListing<'info> {
    #[account(
        mut,
        seeds = [
            b"listing",
            listing.seller.as_ref(),
            listing.token_mint.as_ref(),
            &listing.listing_nonce.to_le_bytes(),
        ],
        bump = listing.bump,
    )]
    pub listing: Account<'info, Listing>,
    
    #[account(mut)]
    pub buyer: Signer<'info>,
    
    /// CHECK: Seller account
    #[account(mut, constraint = seller.key() == listing.seller @ ErrorCode::InvalidSeller)]
    pub seller: AccountInfo<'info>,
    
    #[account(
        mut,
        associated_token::mint = listing.token_mint,
        associated_token::authority = buyer,
    )]
    pub buyer_token_account: Account<'info, TokenAccount>,
    
    #[account(
        mut,
        seeds = [b"escrow", listing.key().as_ref()],
        bump = listing.escrow_bump,
    )]
    pub escrow_token_account: Account<'info, TokenAccount>,
    
    /// CHECK: Platform wallet for collecting fees
    #[account(mut, constraint = platform_wallet.key().to_string() == memeotc_platform::PLATFORM_WALLET_STR @ ErrorCode::InvalidPlatformWallet)]
    pub platform_wallet: AccountInfo<'info>,
    
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
    pub associated_token_program: Program<'info, AssociatedToken>,
}

#[derive(Accounts)]
pub struct CancelListing<'info> {
    #[account(
        mut,
        seeds = [
            b"listing",
            listing.seller.as_ref(),
            listing.token_mint.as_ref(),
            &listing.listing_nonce.to_le_bytes(),
        ],
        bump = listing.bump,
    )]
    pub listing: Account<'info, Listing>,
    
    #[account(mut)]
    pub seller: Signer<'info>,
    
    #[account(
        mut,
        constraint = seller_token_account.owner == seller.key() @ ErrorCode::InvalidTokenAccount,
        constraint = seller_token_account.mint == listing.token_mint @ ErrorCode::InvalidTokenAccount,
    )]
    pub seller_token_account: Account<'info, TokenAccount>,
    
    #[account(
        mut,
        seeds = [b"escrow", listing.key().as_ref()],
        bump = listing.escrow_bump,
    )]
    pub escrow_token_account: Account<'info, TokenAccount>,
    
    pub token_program: Program<'info, Token>,
}

// Data structures
#[account]
pub struct Listing {
    pub seller: Pubkey,           // 32 bytes
    pub token_mint: Pubkey,       // 32 bytes
    pub token_amount: u64,        // 8 bytes
    pub total_price: u64,         // 8 bytes (CHANGED: removed price_per_token)
    pub created_at: i64,          // 8 bytes
    pub expires_at: i64,          // 8 bytes
    pub is_active: bool,          // 1 byte
    pub listing_nonce: u64,       // 8 bytes
    pub bump: u8,                 // 1 byte
    pub escrow_bump: u8,          // 1 byte
}

impl Listing {
    pub const LEN: usize = 32 + 32 + 8 + 8 + 8 + 8 + 1 + 8 + 1 + 1; // 107 bytes
}

// Events
#[event]
pub struct ListingCreated {
    pub listing_id: Pubkey,
    pub seller: Pubkey,
    pub token_mint: Pubkey,
    pub token_amount: u64,
    pub total_price: u64,
    pub expires_at: i64,
}

#[event]
pub struct ListingPurchased {
    pub listing_id: Pubkey,
    pub buyer: Pubkey,
    pub seller: Pubkey,
    pub token_amount: u64,
    pub total_price: u64,
    pub platform_fee: u64,
}

#[event]
pub struct ListingCancelled {
    pub listing_id: Pubkey,
    pub seller: Pubkey,
}

// Error codes
#[error_code]
pub enum ErrorCode {
    #[msg("Invalid duration. Must be between 1 hour and 720 hours (30 days).")]
    InvalidDuration,
    #[msg("Listing is not active.")]
    ListingNotActive,
    #[msg("Listing has expired.")]
    ListingExpired,
    #[msg("Unauthorized access.")]
    Unauthorized,
    #[msg("Mathematical operation caused an overflow.")]
    MathOverflow,
    #[msg("Invalid amount. Amount must be greater than zero.")]
    InvalidAmount,
    #[msg("Invalid token account. Check owner and mint.")]
    InvalidTokenAccount,
    #[msg("Insufficient tokens in seller account.")]
    InsufficientTokens,
    #[msg("Invalid platform wallet address.")]
    InvalidPlatformWallet,
    #[msg("Invalid seller address.")]
    InvalidSeller,
}