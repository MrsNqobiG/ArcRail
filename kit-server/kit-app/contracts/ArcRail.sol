// SPDX-License-Identifier: MIT
// ArcRail's ready-made contracts. Small on purpose: each holds USDC for one job and can only send it to the
// people named when it was made. None can be changed or upgraded after it is put on Arc.
// UNAUDITED. Arc testnet only.
pragma solidity ^0.8.24;

interface IUSDC {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address who) external view returns (uint256);
}

/// Holds a buyer's money for one order. The buyer releases it to the seller; the seller can send it back at any
/// time; after the deadline the buyer can take it back. Fund it by sending USDC to this contract's address.
contract Escrow {
    IUSDC public immutable usdc;
    address public immutable buyer;
    address public immutable seller;
    uint256 public immutable deadline;

    event Released(uint256 amount);
    event Refunded(uint256 amount);

    constructor(address usdc_, address buyer_, address seller_, uint256 deadline_) {
        require(usdc_ != address(0) && buyer_ != address(0) && seller_ != address(0) && buyer_ != seller_, "bad parties");
        require(deadline_ > block.timestamp, "deadline passed");
        usdc = IUSDC(usdc_);
        buyer = buyer_;
        seller = seller_;
        deadline = deadline_;
    }

    function held() external view returns (uint256) {
        return usdc.balanceOf(address(this));
    }

    /// The buyer is happy: everything held goes to the seller.
    function release() external {
        require(msg.sender == buyer, "only the buyer");
        uint256 amount = usdc.balanceOf(address(this));
        require(amount > 0, "nothing held");
        require(usdc.transfer(seller, amount), "transfer failed");
        emit Released(amount);
    }

    /// Everything held goes back to the buyer: by the seller at any time, or by the buyer after the deadline.
    function refund() external {
        require(msg.sender == seller || (msg.sender == buyer && block.timestamp > deadline), "not allowed yet");
        uint256 amount = usdc.balanceOf(address(this));
        require(amount > 0, "nothing held");
        require(usdc.transfer(buyer, amount), "transfer failed");
        emit Refunded(amount);
    }
}

/// Splits whatever USDC it holds between fixed people in fixed shares. Fund it by sending USDC to this
/// contract's address; anyone may then call distribute. The last person gets the rounding remainder.
contract SplitPayout {
    IUSDC public immutable usdc;
    address[] public payees;
    uint256[] public shares;
    uint256 public immutable totalShares;

    event Distributed(uint256 amount);

    constructor(address usdc_, address[] memory payees_, uint256[] memory shares_) {
        require(usdc_ != address(0), "bad token");
        require(payees_.length >= 2 && payees_.length <= 10 && payees_.length == shares_.length, "bad list");
        uint256 total;
        for (uint256 i = 0; i < payees_.length; i++) {
            require(payees_[i] != address(0) && shares_[i] > 0, "bad payee");
            total += shares_[i];
        }
        usdc = IUSDC(usdc_);
        payees = payees_;
        shares = shares_;
        totalShares = total;
    }

    function count() external view returns (uint256) {
        return payees.length;
    }

    function held() external view returns (uint256) {
        return usdc.balanceOf(address(this));
    }

    function distribute() external {
        uint256 amount = usdc.balanceOf(address(this));
        require(amount > 0, "nothing held");
        uint256 left = amount;
        uint256 last = payees.length - 1;
        for (uint256 i = 0; i < last; i++) {
            uint256 part = (amount * shares[i]) / totalShares;
            left -= part;
            require(usdc.transfer(payees[i], part), "transfer failed");
        }
        require(usdc.transfer(payees[last], left), "transfer failed");
        emit Distributed(amount);
    }
}

/// A fixed amount the merchant may collect from one subscriber once per period, for as long as the subscriber
/// keeps the allowance in place and has not cancelled. The contract never holds money.
contract Subscription {
    IUSDC public immutable usdc;
    address public immutable merchant;
    address public immutable subscriber;
    uint256 public immutable amount;
    uint256 public immutable period;
    uint256 public nextDue;
    bool public cancelled;

    event Collected(uint256 amount, uint256 nextDue);
    event Cancelled();

    constructor(address usdc_, address merchant_, address subscriber_, uint256 amount_, uint256 period_) {
        require(usdc_ != address(0) && merchant_ != address(0) && subscriber_ != address(0) && merchant_ != subscriber_, "bad parties");
        require(amount_ > 0 && period_ >= 60, "bad terms");
        usdc = IUSDC(usdc_);
        merchant = merchant_;
        subscriber = subscriber_;
        amount = amount_;
        period = period_;
        nextDue = block.timestamp;
    }

    function collect() external {
        require(msg.sender == merchant, "only the merchant");
        require(!cancelled, "cancelled");
        require(block.timestamp >= nextDue, "not due yet");
        nextDue = block.timestamp + period;
        require(usdc.transferFrom(subscriber, merchant, amount), "transfer failed");
        emit Collected(amount, nextDue);
    }

    /// Either side may end it. It cannot be restarted.
    function cancel() external {
        require(msg.sender == subscriber || msg.sender == merchant, "not a party");
        cancelled = true;
        emit Cancelled();
    }
}

/// A simple yes/no market. People put USDC on yes or no until it closes. The resolver then says which side was
/// right, and the winners share everything in proportion to what they put in. If nobody backed the right side,
/// or the resolver has not answered a week after closing, everyone can take their own money back.
/// This is ArcRail's own small pooled market, not Arc's sample market.
contract YesNoMarket {
    IUSDC public immutable usdc;
    address public immutable resolver;
    uint256 public immutable closesAt;
    string public question;

    mapping(address => uint256) public onYes;
    mapping(address => uint256) public onNo;
    uint256 public totalYes;
    uint256 public totalNo;
    bool public resolved;
    bool public outcome;
    mapping(address => bool) public claimed;

    event Bet(address indexed who, bool yes, uint256 amount);
    event Resolved(bool outcome);
    event Claimed(address indexed who, uint256 amount);

    constructor(address usdc_, address resolver_, uint256 closesAt_, string memory question_) {
        require(usdc_ != address(0) && resolver_ != address(0), "bad parties");
        require(closesAt_ > block.timestamp, "already closed");
        usdc = IUSDC(usdc_);
        resolver = resolver_;
        closesAt = closesAt_;
        question = question_;
    }

    function bet(bool yes, uint256 amount) external {
        require(block.timestamp < closesAt && !resolved, "closed");
        require(amount > 0, "nothing to bet");
        if (yes) {
            onYes[msg.sender] += amount;
            totalYes += amount;
        } else {
            onNo[msg.sender] += amount;
            totalNo += amount;
        }
        require(usdc.transferFrom(msg.sender, address(this), amount), "transfer failed");
        emit Bet(msg.sender, yes, amount);
    }

    function resolve(bool outcome_) external {
        require(msg.sender == resolver, "only the resolver");
        require(block.timestamp >= closesAt, "still open");
        require(!resolved, "already resolved");
        resolved = true;
        outcome = outcome_;
        emit Resolved(outcome_);
    }

    /// What this person can take out right now.
    function owed(address who) public view returns (uint256) {
        if (claimed[who]) return 0;
        uint256 pool = totalYes + totalNo;
        if (resolved) {
            uint256 winners = outcome ? totalYes : totalNo;
            if (winners == 0) return onYes[who] + onNo[who];
            uint256 mine = outcome ? onYes[who] : onNo[who];
            return (pool * mine) / winners;
        }
        if (block.timestamp > closesAt + 7 days) return onYes[who] + onNo[who];
        return 0;
    }

    function claim() external {
        uint256 amount = owed(msg.sender);
        require(amount > 0, "nothing to claim");
        claimed[msg.sender] = true;
        require(usdc.transfer(msg.sender, amount), "transfer failed");
        emit Claimed(msg.sender, amount);
    }
}
